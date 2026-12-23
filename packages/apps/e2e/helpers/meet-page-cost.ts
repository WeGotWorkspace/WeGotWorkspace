// What a call costs one page (meet-call-cost-measure): main-thread time from
// Chrome's own counters, long tasks, React commits, getStats calls, timers,
// animation frames, video elements against their shown size, GPU-heavy CSS,
// a CPU profile and a short trace. Chromium only (CDP).
import type { BrowserContext, CDPSession, Page } from "@playwright/test";

/** Before the page opens: count what the page does, cheaply (no stacks). */
export async function costInit(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    type Counts = {
      getStats: number;
      timeouts: number;
      intervals: number;
      raf: number;
      longTasks: number;
      longMs: number;
      commits: number;
      workers: number;
      renders: Record<string, number> | null;
    };
    const counts: Counts = {
      getStats: 0,
      timeouts: 0,
      intervals: 0,
      raf: 0,
      longTasks: 0,
      longMs: 0,
      commits: 0,
      workers: 0,
      renders: null,
    };
    (window as unknown as { __cost: Counts }).__cost = counts;
    for (const proto of [
      RTCPeerConnection.prototype,
      RTCRtpSender.prototype,
      RTCRtpReceiver.prototype,
    ] as Array<{ getStats: (...args: unknown[]) => unknown }>) {
      const original = proto.getStats;
      proto.getStats = function (this: unknown, ...args: unknown[]) {
        counts.getStats += 1;
        return original.apply(this, args);
      };
    }
    const setTimeoutOriginal = window.setTimeout;
    window.setTimeout = function (handler: TimerHandler, ms?: number, ...rest: unknown[]) {
      if (typeof handler !== "function") return setTimeoutOriginal(handler, ms, ...rest);
      return setTimeoutOriginal(
        (...args: unknown[]) => {
          counts.timeouts += 1;
          (handler as (...a: unknown[]) => void)(...args);
        },
        ms,
        ...rest,
      );
    } as typeof window.setTimeout;
    const setIntervalOriginal = window.setInterval;
    window.setInterval = function (handler: TimerHandler, ms?: number, ...rest: unknown[]) {
      if (typeof handler !== "function") return setIntervalOriginal(handler, ms, ...rest);
      return setIntervalOriginal(
        (...args: unknown[]) => {
          counts.intervals += 1;
          (handler as (...a: unknown[]) => void)(...args);
        },
        ms,
        ...rest,
      );
    } as typeof window.setInterval;
    const rafOriginal = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback: FrameRequestCallback) =>
      rafOriginal((at) => {
        counts.raf += 1;
        callback(at);
      });
    const WorkerOriginal = window.Worker;
    window.Worker = class extends WorkerOriginal {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        counts.workers += 1;
      }
    };
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          counts.longTasks += 1;
          counts.longMs += entry.duration;
        }
      }).observe({ type: "longtask", buffered: false });
    } catch {
      // No long task API.
    }
    // React DevTools hook: one call per commit. With `renders` set, also which
    // components rendered (props or hook state changed since the last commit).
    type Fiber = {
      type: unknown;
      tag: number;
      child: Fiber | null;
      sibling: Fiber | null;
      alternate: Fiber | null;
      memoizedProps: unknown;
      memoizedState: unknown;
    };
    const seen = new WeakMap<object, [unknown, unknown]>();
    const nameOf = (type: unknown): string => {
      if (!type || typeof type === "string") return "";
      const t = type as { displayName?: string; name?: string; render?: unknown; type?: unknown };
      return t.displayName || t.name || nameOf(t.render) || nameOf(t.type) || "";
    };
    // An update root: a component that rendered while no component above it did.
    // Its source text (start) finds it in a minified build.
    const roots: Record<string, number> = {};
    (window as unknown as { __costRoots: Record<string, number> }).__costRoots = roots;
    const walk = (root: Fiber | null) => {
      const stack: Array<[Fiber, boolean]> = root ? [[root, false]] : [];
      while (stack.length) {
        const [fiber, above] = stack.pop() as [Fiber, boolean];
        let rendered = false;
        // Function, class, forwardRef, memo, simple memo components.
        if ([0, 1, 11, 14, 15].includes(fiber.tag)) {
          const last = seen.get(fiber) ?? (fiber.alternate ? seen.get(fiber.alternate) : undefined);
          if (!last || last[0] !== fiber.memoizedProps || last[1] !== fiber.memoizedState) {
            rendered = true;
            const name = nameOf(fiber.type) || `tag${fiber.tag}`;
            const renders = counts.renders as Record<string, number>;
            renders[name] = (renders[name] ?? 0) + 1;
            if (!above && last) {
              const t = fiber.type as { render?: unknown; type?: unknown };
              const fn = typeof t === "function" ? t : (t?.render ?? t?.type);
              // Which hooks hold a new value: the state that started this render.
              const changed: string[] = [];
              let hook = fiber.memoizedState as { memoizedState?: unknown; next?: unknown } | null;
              let before = (fiber.alternate?.memoizedState ?? null) as typeof hook;
              for (let index = 0; hook && before && index < 200; index += 1) {
                const value = hook.memoizedState;
                const isEffect =
                  value && typeof value === "object" && "create" in (value as object);
                const isMemo =
                  Array.isArray(value) && value.length === 2 && Array.isArray(value[1]);
                if (
                  !isEffect &&
                  !isMemo &&
                  value !== before.memoizedState &&
                  typeof value !== "function"
                ) {
                  let preview = "";
                  try {
                    preview =
                      typeof value === "object"
                        ? Object.keys(value as object)
                            .slice(0, 4)
                            .join(",")
                        : typeof value;
                  } catch {
                    preview = typeof value;
                  }
                  changed.push(`#${index}=${preview.slice(0, 40)}`);
                }
                hook = hook.next as typeof hook;
                before = before.next as typeof before;
              }
              const key = `${name} [${changed.slice(0, 4).join(" ")}] ${String(fn).slice(0, 100).replace(/\s+/g, " ")}`;
              roots[key] = (roots[key] ?? 0) + 1;
            }
          }
          const pair: [unknown, unknown] = [fiber.memoizedProps, fiber.memoizedState];
          seen.set(fiber, pair);
          if (fiber.alternate) seen.set(fiber.alternate, pair);
        }
        if (fiber.sibling) stack.push([fiber.sibling, above]);
        if (fiber.child) stack.push([fiber.child, above || rendered]);
      }
    };
    (window as unknown as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(),
      supportsFiber: true,
      isDisabled: false,
      inject: () => 1,
      checkDCE: () => {},
      onScheduleFiberRoot: () => {},
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
        counts.commits += 1;
        if (counts.renders) walk(root.current);
      },
    };
  });
}

type Counts = {
  getStats: number;
  timeouts: number;
  intervals: number;
  raf: number;
  longTasks: number;
  longMs: number;
  commits: number;
  workers: number;
};

export type VideoRow = {
  tile: string;
  w: number;
  h: number;
  shownW: number;
  shownH: number;
  onScreen: boolean;
  paused: boolean;
  fps: number;
};

export type WindowCost = {
  rate: number;
  ms: number;
  /** Chrome's per-renderer counters, ms per second of wall time. */
  taskMsPerS: number;
  scriptMsPerS: number;
  layoutMsPerS: number;
  styleMsPerS: number;
  layoutsPerS: number;
  stylesPerS: number;
  heapMb: number;
  nodes: number;
  /** Init-script counts per second. */
  perS: Record<keyof Counts, number>;
  longTaskMsPerS: number;
  videos: VideoRow[];
};

function metricMap(metrics: Array<{ name: string; value: number }>): Record<string, number> {
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

export class PageCost {
  private constructor(
    readonly page: Page,
    readonly cdp: CDPSession,
  ) {}

  static async attach(page: Page): Promise<PageCost> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable", { timeDomain: "timeTicks" });
    return new PageCost(page, cdp);
  }

  async throttle(rate: number): Promise<void> {
    await this.cdp.send("Emulation.setCPUThrottlingRate", { rate });
  }

  private async counts(): Promise<Counts> {
    return this.page.evaluate(() => {
      const { renders: _renders, ...rest } = (
        window as unknown as { __cost: Counts & { renders: unknown } }
      ).__cost;
      return rest;
    });
  }

  private async videoFrames(): Promise<number[]> {
    return this.page.evaluate(() =>
      [...document.querySelectorAll("video")].map(
        (video) => video.getVideoPlaybackQuality().totalVideoFrames,
      ),
    );
  }

  async videos(framesBefore: number[], seconds: number): Promise<VideoRow[]> {
    return this.page.evaluate(
      ({ before, secs }) => {
        const dpr = window.devicePixelRatio;
        return [...document.querySelectorAll("video")].map((video, index) => {
          const rect = video.getBoundingClientRect();
          const tile = video.closest(".meet-peer-tile");
          const name =
            tile?.querySelector(".meet-peer-tile__name")?.textContent?.trim() ??
            (video.closest(".sr-only") ? "(hidden)" : (video.className || "(video)").slice(0, 40));
          const onScreen =
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > 0 &&
            rect.right > 0 &&
            rect.top < innerHeight &&
            rect.left < innerWidth &&
            !video.closest(".sr-only");
          const frames = video.getVideoPlaybackQuality().totalVideoFrames;
          return {
            tile: name.slice(0, 40),
            w: video.videoWidth,
            h: video.videoHeight,
            shownW: Math.round(rect.width * dpr),
            shownH: Math.round(rect.height * dpr),
            onScreen,
            paused: video.paused,
            fps: Math.round(((frames - (before[index] ?? frames)) / secs) * 10) / 10,
          };
        });
      },
      { before: framesBefore, secs: seconds },
    );
  }

  /** One measuring window at `rate` x CPU slowdown (already applied and settled). */
  async window(rate: number, ms: number): Promise<WindowCost> {
    const m0 = metricMap((await this.cdp.send("Performance.getMetrics")).metrics);
    const c0 = await this.counts();
    const f0 = await this.videoFrames();
    const t0 = Date.now();
    await this.page.waitForTimeout(ms);
    const m1 = metricMap((await this.cdp.send("Performance.getMetrics")).metrics);
    const c1 = await this.counts();
    const wall = (Date.now() - t0) / 1000;
    const per = (a: number, b: number) => Math.round(((b - a) / wall) * 10) / 10;
    const msPer = (key: string) =>
      Math.round((((m1[key] ?? 0) - (m0[key] ?? 0)) * 1000 * 10) / wall) / 10;
    const perS = Object.fromEntries(
      (Object.keys(c1) as Array<keyof Counts>).map((key) => [key, per(c0[key], c1[key])]),
    ) as Record<keyof Counts, number>;
    return {
      rate,
      ms,
      taskMsPerS: msPer("TaskDuration"),
      scriptMsPerS: msPer("ScriptDuration"),
      layoutMsPerS: msPer("LayoutDuration"),
      styleMsPerS: msPer("RecalcStyleDuration"),
      layoutsPerS: per(m0.LayoutCount ?? 0, m1.LayoutCount ?? 0),
      stylesPerS: per(m0.RecalcStyleCount ?? 0, m1.RecalcStyleCount ?? 0),
      heapMb: Math.round(((m1.JSHeapUsedSize ?? 0) / 1048576) * 10) / 10,
      nodes: m1.Nodes ?? 0,
      perS,
      longTaskMsPerS: per(c0.longMs, c1.longMs),
      videos: await this.videos(f0, wall),
    };
  }

  /** Components that rendered per second over `ms` (walks the tree on every commit). */
  async renders(
    ms: number,
  ): Promise<{ components: Array<[string, number]>; roots: Array<[string, number]> }> {
    await this.page.evaluate(() => {
      (window as unknown as { __cost: { renders: Record<string, number> | null } }).__cost.renders =
        {};
      const roots = (window as unknown as { __costRoots: Record<string, number> }).__costRoots;
      for (const key of Object.keys(roots)) delete roots[key];
    });
    await this.page.waitForTimeout(ms);
    const renders = await this.page.evaluate(() => {
      const cost = (window as unknown as { __cost: { renders: Record<string, number> | null } })
        .__cost;
      const out = cost.renders ?? {};
      cost.renders = null;
      return {
        out,
        roots: { ...(window as unknown as { __costRoots: Record<string, number> }).__costRoots },
      };
    });
    const perSecond = (map: Record<string, number>, top: number) =>
      Object.entries(map)
        .map(([name, n]) => [name, Math.round((n / (ms / 1000)) * 10) / 10] as [string, number])
        .sort((a, b) => b[1] - a[1])
        .slice(0, top);
    return { components: perSecond(renders.out, 60), roots: perSecond(renders.roots, 30) };
  }

  /** Sampled CPU profile: self time per source position (map with the build's source maps). */
  async profile(
    ms: number,
  ): Promise<Array<{ fn: string; url: string; line: number; col: number; selfMs: number }>> {
    await this.cdp.send("Profiler.enable");
    await this.cdp.send("Profiler.setSamplingInterval", { interval: 500 });
    await this.cdp.send("Profiler.start");
    await this.page.waitForTimeout(ms);
    const { profile } = await this.cdp.send("Profiler.stop");
    await this.cdp.send("Profiler.disable");
    const total = (profile.endTime - profile.startTime) / 1000;
    const samples = profile.samples?.length ?? 1;
    const msPerSample = total / samples;
    const rows = new Map<
      string,
      { fn: string; url: string; line: number; col: number; selfMs: number }
    >();
    for (const node of profile.nodes) {
      const hits = node.hitCount ?? 0;
      if (!hits) continue;
      const { functionName, url, lineNumber, columnNumber } = node.callFrame;
      const key = `${functionName}|${url}|${lineNumber}|${columnNumber}`;
      const row = rows.get(key) ?? {
        fn: functionName || "(anonymous)",
        url,
        line: lineNumber,
        col: columnNumber,
        selfMs: 0,
      };
      row.selfMs += hits * msPerSample;
      rows.set(key, row);
    }
    return [...rows.values()]
      .map((row) => ({ ...row, selfMs: Math.round((row.selfMs / (ms / 1000)) * 100) / 100 }))
      .sort((a, b) => b.selfMs - a.selfMs)
      .slice(0, 400);
  }

  /** Running animations and GPU-heavy styles on the page now. */
  async heavyCss(): Promise<Record<string, unknown>> {
    return this.page.evaluate(() => {
      const label = (el: Element) =>
        `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 2).join(".")}`.slice(
          0,
          70,
        );
      const blur: string[] = [];
      const backdrop: string[] = [];
      const shadow: string[] = [];
      const animated: string[] = [];
      const willChange: string[] = [];
      for (const el of document.querySelectorAll("body *")) {
        const style = getComputedStyle(el);
        if (style.backdropFilter && style.backdropFilter !== "none") backdrop.push(label(el));
        if (style.filter && /blur/.test(style.filter)) blur.push(label(el));
        if (style.boxShadow && style.boxShadow !== "none") shadow.push(label(el));
        if (style.willChange && style.willChange !== "auto") willChange.push(label(el));
        if (style.animationName && style.animationName !== "none") {
          animated.push(`${label(el)} ${style.animationName} ${style.animationPlayState}`);
        }
      }
      const uniq = (list: string[]) => {
        const map = new Map<string, number>();
        for (const item of list) map.set(item, (map.get(item) ?? 0) + 1);
        return [...map.entries()].map(([k, n]) => (n > 1 ? `${k} x${n}` : k));
      };
      return {
        runningAnimations: document.getAnimations().filter((a) => a.playState === "running").length,
        animated: uniq(animated),
        backdrop: uniq(backdrop),
        blur: uniq(blur),
        shadow: uniq(shadow).slice(0, 40),
        willChange: uniq(willChange),
      };
    });
  }
}

/** Busy ms per second per thread, and the main thread's big event kinds, from a trace file. */
export function traceSummary(
  json: string,
  pid: number | null,
  seconds: number,
): Record<string, unknown> {
  const parsed = JSON.parse(json) as { traceEvents: Array<Record<string, unknown>> };
  const events = parsed.traceEvents;
  const threadNames = new Map<string, string>();
  for (const e of events) {
    if (e.ph === "M" && e.name === "thread_name") {
      threadNames.set(`${e.pid}:${e.tid}`, String((e.args as { name?: string })?.name ?? ""));
    }
  }
  // The renderer with the most main-thread work, if no pid given.
  const busy = new Map<string, number>();
  const kinds = new Map<string, number>();
  for (const e of events) {
    if (e.ph !== "X" || typeof e.dur !== "number") continue;
    if (pid !== null && e.pid !== pid) continue;
    const thread = threadNames.get(`${e.pid}:${e.tid}`) ?? `tid${e.tid}`;
    if (e.name === "ThreadControllerImpl::RunTask" || e.name === "RunTask") {
      const key = `${e.pid} ${thread}`;
      busy.set(key, (busy.get(key) ?? 0) + (e.dur as number) / 1000);
    }
    if (thread === "CrRendererMain") {
      const key = `${e.pid} ${String(e.name)}`;
      kinds.set(key, (kinds.get(key) ?? 0) + (e.dur as number) / 1000);
    }
  }
  const per = (map: Map<string, number>, top: number) =>
    [...map.entries()]
      .map(([k, ms]) => [k, Math.round((ms / seconds) * 10) / 10] as [string, number])
      .sort((a, b) => b[1] - a[1])
      .slice(0, top);
  return { threads: per(busy, 25), mainEvents: per(kinds, 40) };
}
