// A DevTools trace of one tab's renderer, summed per thread (#2807).
import type { Page } from "@playwright/test";

type TraceEvent = {
  ph: string;
  name: string;
  pid: number;
  tid: number;
  ts?: number;
  dur?: number;
  args?: { name?: string };
};

/**
 * Trace `page` for `ms` and return the busy time of each thread of its
 * renderer, in ms per second: top-level tasks, overlaps counted once. The
 * main thread is `CrRendererMain`, a worker `DedicatedWorker thread`. The
 * renderer is the one whose main thread was busiest, so trace a browser with
 * one tab.
 */
export async function rendererThreadsMsPerS(
  page: Page,
  ms: number,
): Promise<Record<string, number>> {
  const session = await page.context().newCDPSession(page);
  const done = new Promise<string>((resolve) => {
    session.on("Tracing.tracingComplete", (event: { stream?: string }) =>
      resolve(event.stream ?? ""),
    );
  });
  await session.send("Tracing.start", {
    transferMode: "ReturnAsStream",
    traceConfig: { recordMode: "recordContinuously", includedCategories: ["toplevel"] },
  } as never);
  await page.waitForTimeout(ms);
  await session.send("Tracing.end");
  const stream = await done;
  let text = "";
  for (;;) {
    const part = (await session.send("IO.read", { handle: stream, size: 1 << 20 } as never)) as {
      data: string;
      eof: boolean;
      base64Encoded?: boolean;
    };
    text += part.base64Encoded ? Buffer.from(part.data, "base64").toString("utf8") : part.data;
    if (part.eof) break;
  }
  await session.send("IO.close", { handle: stream } as never);
  await session.detach().catch(() => {});
  const parsed = JSON.parse(text) as TraceEvent[] | { traceEvents: TraceEvent[] };
  return busyPerThread(Array.isArray(parsed) ? parsed : parsed.traceEvents, ms / 1000);
}

/** Busy ms/s per thread name, for the renderer whose main thread was busiest: the traced tab. */
function busyPerThread(events: readonly TraceEvent[], seconds: number): Record<string, number> {
  const names = new Map<string, string>();
  for (const event of events) {
    if (event.ph === "M" && event.name === "thread_name") {
      names.set(`${event.pid}:${event.tid}`, event.args?.name ?? String(event.tid));
    }
  }
  const spans = new Map<string, Array<[number, number]>>();
  for (const event of events) {
    if (event.ph !== "X" || event.ts === undefined || !event.dur) continue;
    const key = `${event.pid}:${event.tid}`;
    const list = spans.get(key) ?? [];
    list.push([event.ts, event.ts + event.dur]);
    spans.set(key, list);
  }
  const perProcess = new Map<number, Record<string, number>>();
  for (const [key, list] of spans) {
    list.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let end = Number.NEGATIVE_INFINITY;
    for (const [from, to] of list) {
      if (to <= end) continue;
      total += to - Math.max(from, end);
      end = to;
    }
    const pid = Number(key.split(":")[0]);
    const name = names.get(key) ?? key;
    const busy = perProcess.get(pid) ?? {};
    busy[name] = Math.round(((busy[name] ?? 0) + total / 1000 / seconds) * 10) / 10;
    perProcess.set(pid, busy);
  }
  let best: Record<string, number> = {};
  for (const busy of perProcess.values()) {
    if ((busy.CrRendererMain ?? -1) > (best.CrRendererMain ?? -1)) best = busy;
  }
  return best;
}
