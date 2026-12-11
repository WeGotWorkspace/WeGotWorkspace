// A DevTools trace of one tab's renderer, summed per thread (#2807).
import type { Page } from "@playwright/test";

type TraceEvent = {
  ph: string;
  name: string;
  pid: number;
  tid: number;
  ts?: number;
  dur?: number;
  args?: { name?: string; data?: { frames?: Array<{ processId?: number; parent?: string }> } };
};

/**
 * Trace `page` for `ms` and return the busy time of each thread of its
 * renderer, in ms per second: top-level tasks, overlaps counted once. The
 * main thread is `CrRendererMain`, a worker `DedicatedWorker thread`. The
 * trace is read as a stream, one event per line, and only what the sum needs
 * is kept.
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
  const events: TraceEvent[] = [];
  const keep = (line: string) => {
    const text = line
      .trim()
      .replace(/^[[{]?"?traceEvents"?:?\[?/, "")
      .replace(/^,|,$/g, "");
    if (!text.startsWith("{")) return;
    let event: TraceEvent;
    try {
      event = JSON.parse(text) as TraceEvent;
    } catch {
      return;
    }
    if (event.ph === "X" && event.dur) {
      events.push({
        ph: "X",
        name: "",
        pid: event.pid,
        tid: event.tid,
        ts: event.ts,
        dur: event.dur,
      });
    } else if (event.name === "thread_name" || event.name === "TracingStartedInBrowser") {
      events.push(event);
    }
  };
  let carry = "";
  for (;;) {
    const part = (await session.send("IO.read", { handle: stream, size: 1 << 20 } as never)) as {
      data: string;
      eof: boolean;
      base64Encoded?: boolean;
    };
    carry += part.base64Encoded ? Buffer.from(part.data, "base64").toString("utf8") : part.data;
    const lines = carry.split("\n");
    carry = lines.pop() ?? "";
    for (const line of lines) keep(line);
    if (part.eof) break;
  }
  keep(carry);
  await session.send("IO.close", { handle: stream } as never);
  await session.detach().catch(() => {});
  return busyPerThread(events, ms / 1000);
}

function busyPerThread(events: readonly TraceEvent[], seconds: number): Record<string, number> {
  const started = events.find((event) => event.name === "TracingStartedInBrowser");
  const pid = started?.args?.data?.frames?.find((frame) => !frame.parent)?.processId;
  const names = new Map<number, string>();
  for (const event of events) {
    if (event.ph === "M" && event.name === "thread_name" && event.pid === pid) {
      names.set(event.tid, event.args?.name ?? String(event.tid));
    }
  }
  const spans = new Map<number, Array<[number, number]>>();
  for (const event of events) {
    if (event.pid !== pid || event.ph !== "X" || event.ts === undefined || !event.dur) continue;
    const list = spans.get(event.tid) ?? [];
    list.push([event.ts, event.ts + event.dur]);
    spans.set(event.tid, list);
  }
  const busy: Record<string, number> = {};
  for (const [tid, list] of spans) {
    list.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let end = Number.NEGATIVE_INFINITY;
    for (const [from, to] of list) {
      if (to <= end) continue;
      total += to - Math.max(from, end);
      end = to;
    }
    const name = names.get(tid) ?? String(tid);
    busy[name] = Math.round(((busy[name] ?? 0) + total / 1000 / seconds) * 10) / 10;
  }
  return busy;
}
