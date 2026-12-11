import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  hintUsers,
  linkStats,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";

/**
 * Manual measurement, skipped unless `WGW_MEET_MEASURE=1`: what speech levels
 * and stats polling cost one viewer in a Chrome call of 6. Everyone runs the
 * same build; with `WGW_MEET_MEASURE_BEFORE_URL` the call runs once on that
 * build ("before") and once on this one ("after"), both on the same API.
 *
 * Per build it traces the second person's tab and reports, in ms of thread
 * time per second, the renderer main thread and its audio threads, plus how
 * often the page called `getStats` and how many AudioContexts it held open.
 * It was written to compare remote speech levels read from RTP against one
 * analyser per person; that change was dropped (the RTP reads block the main
 * thread), so today it shows the stats sharing and any speech-level change.
 *
 *   WGW_MEET_MEASURE=1 \
 *   WGW_MEET_MEASURE_BEFORE_URL=http://127.0.0.1:<main app port> \
 *   WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<this app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-speech-stats-measure.spec.ts
 *
 * Optional: `WGW_MEET_MEASURE_SETTLE_S` (default 15), `WGW_MEET_MEASURE_WINDOW_S`
 * (default 20), `WGW_MEET_MEASURE_RUNS` (default 1) and `WGW_MEET_MEASURE_OUT`.
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const BEFORE_URL = process.env.WGW_MEET_MEASURE_BEFORE_URL;
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 15) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 20) * 1000;
const RUNS = Number(process.env.WGW_MEET_MEASURE_RUNS ?? 1);
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-speech-stats");
const PEOPLE = 6;

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
});

/** Before the app loads: count `getStats` calls and live AudioContexts. */
function countAudioAndStats(): void {
  const counts = { pcStats: 0, receiverStats: 0, senderStats: 0, contexts: 0 };
  (window as unknown as { __speechStats: typeof counts }).__speechStats = counts;
  const wrap = (proto: { getStats: (...args: never[]) => unknown }, key: keyof typeof counts) => {
    const original = proto.getStats;
    proto.getStats = function (this: unknown, ...args: never[]) {
      counts[key] += 1;
      return original.apply(this, args);
    };
  };
  wrap(RTCPeerConnection.prototype, "pcStats");
  wrap(RTCRtpReceiver.prototype, "receiverStats");
  wrap(RTCRtpSender.prototype, "senderStats");
  const Native = window.AudioContext;
  window.AudioContext = class extends Native {
    constructor(...args: ConstructorParameters<typeof AudioContext>) {
      super(...args);
      counts.contexts += 1;
      const close = this.close.bind(this);
      this.close = () => {
        counts.contexts -= 1;
        return close();
      };
    }
  } as typeof AudioContext;
}

/** Connected links; video may come as frames over the data channel, so RTP frame counts do not tell. */
async function connectedLinks(page: Page): Promise<number> {
  return (await linkStats(page)).filter((link) => link.state === "connected").length;
}

type Counts = { pcStats: number; receiverStats: number; senderStats: number; contexts: number };

async function counts(page: Page): Promise<Counts> {
  return page.evaluate(() => (window as unknown as { __speechStats: Counts }).__speechStats);
}

/**
 * A DevTools trace of `page` for `ms`: only the events the summary needs. The
 * trace covers every tab's renderer, too large for one string, so it is read
 * as a stream, one event per line.
 */
async function trace(page: Page, ms: number): Promise<TraceEvent[]> {
  const session = await page.context().newCDPSession(page);
  const done = new Promise<string>((resolve) => {
    session.on("Tracing.tracingComplete", (event: { stream?: string }) =>
      resolve(event.stream ?? ""),
    );
  });
  await session.send("Tracing.start", {
    transferMode: "ReturnAsStream",
    traceConfig: {
      recordMode: "recordContinuously",
      includedCategories: ["toplevel", "audio", "disabled-by-default-devtools.timeline"],
    },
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
  return events;
}

type TraceEvent = {
  ph: string;
  name: string;
  pid: number;
  tid: number;
  ts?: number;
  dur?: number;
  args?: { name?: string; data?: { frames?: Array<{ processId?: number; parent?: string }> } };
};

/** Top-level task time per thread of the page's renderer, ms per second. */
function rendererThreads(events: readonly TraceEvent[], seconds: number): Record<string, number> {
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

type Row = {
  label: string;
  main: number;
  audio: number;
  threads: Record<string, number>;
  pcStatsPerS: number;
  receiverStatsPerS: number;
  contexts: number;
};

async function measureCall(
  browser: Parameters<typeof openCallTab>[0],
  users: readonly string[],
  baseURL: string | undefined,
  label: string,
): Promise<{ row: Row; tabs: CallTab[] }> {
  const channelId = await teamChannel(`e2e-speech-measure-${Date.now().toString(36)}`, users);
  const tabs: CallTab[] = [];
  for (const user of users) {
    tabs.push(
      await openCallTab(browser, user, channelId, {
        baseURL,
        viewport: { width: 1280, height: 800 },
        beforeOpen: (context) => context.addInitScript(countAudioAndStats),
      }),
    );
  }
  await startCall(tabs);
  for (const tab of tabs) {
    await expect
      .poll(() => connectedLinks(tab.page), { timeout: 120_000, message: `${tab.user} links` })
      .toBe(users.length - 1);
  }
  const viewer = tabs[1]!.page;
  await viewer.waitForTimeout(SETTLE_MS);
  const before = await counts(viewer);
  const startedAt = Date.now();
  const events = await trace(viewer, WINDOW_MS);
  const seconds = (Date.now() - startedAt) / 1000;
  const after = await counts(viewer);
  const threads = rendererThreads(events, WINDOW_MS / 1000);
  const audio = Object.entries(threads)
    .filter(([name]) => /audio/i.test(name))
    .reduce((total, [, value]) => total + value, 0);
  const row: Row = {
    label,
    main: threads.CrRendererMain ?? 0,
    audio: Math.round(audio * 10) / 10,
    threads,
    pcStatsPerS: Math.round(((after.pcStats - before.pcStats) / seconds) * 10) / 10,
    receiverStatsPerS:
      Math.round(((after.receiverStats - before.receiverStats) / seconds) * 10) / 10,
    contexts: after.contexts,
  };
  return { row, tabs };
}

/** Written after every call, so a later call that fails keeps the earlier rows. */
function report(rows: Row[], file: string): void {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  const lines = [
    `| ${PEOPLE} people, viewer | main ms/s | audio threads ms/s | pc.getStats/s | receiver.getStats/s | AudioContexts |`,
    "|---|---|---|---|---|---|",
    ...rows.map(
      (row) =>
        `| ${row.label} | ${row.main} | ${row.audio} | ${row.pcStatsPerS} | ${row.receiverStatsPerS} | ${row.contexts} |`,
    ),
  ];
  console.log(lines.join("\n"));
  test.info().annotations.push({ type: "speech-stats", description: lines.join("\n") });
}

test(`call of ${PEOPLE}: speech levels and stats polling`, async ({ browser }) => {
  test.setTimeout(RUNS * 12 * 60_000);
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const file = path.join(OUT, `speech-stats-${Date.now()}.json`);
  const rows: Row[] = [];
  for (let run = 1; run <= RUNS; run += 1) {
    for (const [label, url] of [
      ...(BEFORE_URL ? [["before", BEFORE_URL] as const] : []),
      ["after", undefined] as const,
    ]) {
      const call = await measureCall(browser, users, url, `${label} ${run}`);
      for (const tab of call.tabs) await tab.context.close();
      rows.push(call.row);
      report(rows, file);
    }
  }
});
