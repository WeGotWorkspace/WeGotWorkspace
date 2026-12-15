// Shared by the video frames spec (#2634, #2635, #2636): the small-tree
// override, the frames carrier's state, and a sampler that times freezes of
// one tile at 20 ms resolution, across track swaps.
import type { BrowserContext, Page } from "@playwright/test";

/** Same key as `MEET_RELAY_DEV_KICK_IN_KEY` in `meet-relay-stats.ts`. */
const KICK_IN_KEY = "wgw.dev.meetRelayKickIn";

/** Before the page opens: the tree kicks in above `viewers` viewers (development builds). */
export function smallTreeInit(viewers: number) {
  return async (context: BrowserContext): Promise<void> => {
    await context.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
      key: KICK_IN_KEY,
      value: String(viewers),
    });
  };
}

export type LipSync = {
  offset: number | null;
  rtt: number | null;
  audio: number | null;
  held: number | null;
  sync: {
    offset: number | null;
    target: number | null;
    video: number | null;
    audio: number | null;
    lipSync: number | null;
    shown: number;
    skipped: number;
    late: number;
    held: number;
  } | null;
};

export type LinkOutStats = {
  frames: number;
  keys: number;
  bytes: number;
  paced: [number, number, number];
  chain: number;
  waitKey: number;
  keyAsks: number;
  rateKbps: number | null;
  queued: number;
};

export type FramesState = {
  sending: {
    targets: string[];
    encoding: boolean;
    links: string[];
    choice: { carrier: string; codec?: number; width?: number; height?: number } | null;
    receivers: Record<string, number[] | null>;
    keyAsks: { asks: number; sent: number; absorbed: number; retries: number };
    /** The camera rungs each target gets (#2638). */
    rungs: Record<string, number[]>;
    /** The small rung's encoder is open. */
    small: boolean;
  };
  relaying: {
    source: string | null;
    kids: string[];
    links: string[];
    announced?: boolean;
    open?: string[];
    inIdx?: number | null;
    sourceStreams?: { idx: number; sender: string; kind: string; rung?: number }[];
    keyAsks: { asks: number; sent: number; absorbed: number; retries: number } | null;
    rungs: Record<string, number[]>;
    askedUp: "main" | "small" | "both" | null;
    /** Per child and rung: link-out counters and the bytes queued on that link (#2761). */
    linkOut?: Record<string, Record<string, LinkOutStats>>;
    /** The codec worker holds the tab's frame channels (#2807). */
    workerLinks?: boolean;
  };
  receiving: Record<
    string,
    {
      relay: string;
      shown: number;
      /** The sender's frames the shown ones stand for (#2727). */
      sent: number;
      /** Each rung's receiver counters (#2761). */
      rx?: Record<string, Record<string, number | number[]>>;
      codec: number | null;
      lip: LipSync | null;
      /** The rung this tab asks for, and the rung its tile shows (#2638). */
      want: "main" | "small";
      rung: number | null;
    }
  >;
  planFrames: boolean;
};

/** The frames carrier's state on this tab, or null. */
export async function framesState(page: Page): Promise<FramesState | null> {
  return page.evaluate(
    () =>
      (
        window as unknown as { __wgwRelayTree?: { state: () => { frames: FramesState | null } } }
      ).__wgwRelayTree?.state().frames ?? null,
  );
}

/**
 * Start sampling `name`'s tile every 20 ms: the time of each new frame shown,
 * whichever track plays. `freezeReport` reads it back.
 */
export async function startFreezeWatch(page: Page, name: string): Promise<void> {
  await page.evaluate((who) => {
    const w = window as unknown as {
      __freeze?: { frames: number[]; tracks: Array<[number, string]>; timer: number };
    };
    if (w.__freeze) clearInterval(w.__freeze.timer);
    const watch = { frames: [] as number[], tracks: [] as Array<[number, string]>, timer: 0 };
    let last = -1;
    let lastTrack = "";
    watch.timer = window.setInterval(() => {
      const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
        (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.trim() === who,
      );
      const video = tile?.querySelector<HTMLVideoElement>(
        ".meet-peer-tile__media:not(.sr-only) video",
      );
      if (!video) return;
      const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
      const now = performance.now();
      if (track && track.id !== lastTrack) {
        lastTrack = track.id;
        watch.tracks.push([now, track.id]);
      }
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      if (frames !== last) {
        last = frames;
        watch.frames.push(now);
      }
    }, 20);
    w.__freeze = watch;
  }, name);
}

export type FreezeReport = {
  /** Frames shown per second over the window. */
  fps: number;
  /** Longest time without a new frame, ms. */
  longestMs: number;
  /** The usual time between two frames (median gap), ms. */
  intervalMs: number;
  /** Breaks: gaps of 1.8 intervals or more (a frame or more missing; samples are 20 ms). */
  breaks: number;
  /**
   * Median recovery from a break: the gap minus one interval, so the time
   * from when the next frame was due to when one showed (as in spike #2567).
   */
  recoveryMedianMs: number | null;
  /** Gaps of at least 500 ms, counted as freezes. */
  freezes: number;
  /** Track swaps seen in the window. */
  swaps: number;
};

/** Freezes of the watched tile between `from` and `to` (page `performance.now()`), then reset. */
export async function freezeReport(page: Page, from?: number, to?: number): Promise<FreezeReport> {
  return page.evaluate(
    ({ start, end }) => {
      const w = window as unknown as {
        __freeze?: { frames: number[]; tracks: Array<[number, string]> };
      };
      const watch = w.__freeze ?? { frames: [], tracks: [] };
      const lo = start ?? watch.frames[0] ?? 0;
      const hi = end ?? performance.now();
      const frames = watch.frames.filter((at) => at >= lo && at <= hi);
      const gaps: number[] = [];
      let previous = lo;
      for (const at of frames) {
        gaps.push(at - previous);
        previous = at;
      }
      gaps.push(hi - previous);
      const sorted = [...gaps].sort((a, b) => a - b);
      const interval = sorted[sorted.length >> 1] ?? 0;
      const recoveries = gaps
        .filter((gap) => gap >= interval * 1.8)
        .map((gap) => gap - interval)
        .sort((a, b) => a - b);
      return {
        fps: frames.length / Math.max(0.001, (hi - lo) / 1000),
        longestMs: Math.round(Math.max(0, ...gaps)),
        intervalMs: Math.round(interval),
        breaks: recoveries.length,
        recoveryMedianMs: recoveries.length
          ? Math.round(recoveries[recoveries.length >> 1] as number)
          : null,
        freezes: gaps.filter((gap) => gap >= 500).length,
        swaps: watch.tracks.filter(([at]) => at >= lo && at <= hi).length,
      };
    },
    { start: from, end: to },
  );
}

/** This page's `performance.now()`. */
export async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now());
}

/** Call the development fault hooks of this page (`__wgwFramesFaults`). */
export async function faults(
  page: Page,
  call: { loss?: number; rate?: number | null; cut?: number; peer?: string },
): Promise<void> {
  await page.evaluate((args) => {
    const hooks = (
      window as unknown as {
        __wgwFramesFaults?: {
          setLoss(share: number, peer?: string): void;
          setRate(kbps: number | null, peer?: string): void;
          cut(ms: number): void;
        };
      }
    ).__wgwFramesFaults;
    if (!hooks) throw new Error("no frames fault hooks on this page");
    if (args.loss !== undefined) hooks.setLoss(args.loss, args.peer);
    if (args.rate !== undefined) hooks.setRate(args.rate, args.peer);
    if (args.cut !== undefined) hooks.cut(args.cut);
  }, call);
}

/** The height of the picture `name`'s tile plays, in video pixels; 0 while none. */
export async function tileVideoHeight(page: Page, name: string): Promise<number> {
  return page.evaluate((who) => {
    const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
      (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who) ?? false,
    );
    return (
      tile?.querySelector<HTMLVideoElement>(".meet-peer-tile__media:not(.sr-only) video")
        ?.videoHeight ?? 0
    );
  }, name);
}
