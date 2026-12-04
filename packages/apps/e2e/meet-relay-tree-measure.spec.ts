import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, resetApiBudgetAfterSetup, test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  cameraOff,
  closeCallChat,
  deleteTeam,
  pinTile,
  relayTreeInit,
  relayFramesSent,
  setRelaySwitch,
  tilePlays,
  tileSource,
  treeState,
} from "./helpers/meet-relay-tree";
import {
  latencyInit,
  percentile,
  startLatencyProbe,
  stopLatencyProbe,
  type LatencySamples,
} from "./helpers/meet-latency";

/**
 * Manual measurement for #2562, skipped unless `WGW_MEET_MEASURE=1`: one
 * speaker ("Hint 1", the only camera on) pinned by everyone else, with 6 and
 * 10 people, the relay tree off and on. Per call it reports the speaker's
 * upload and encode time, the relays' upload and encode time, the height and
 * freezes the viewers see, and how many relays and children were planned.
 * It also reports the delay from the speaker's camera to each viewer's
 * screen (p50 and p95, direct and relayed) and how far video runs behind the
 * speaker's audio there; see `helpers/meet-latency.ts` for the method.
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-relay-tree-measure.spec.ts
 *
 * "On" uses the development override, so the app must be a development build
 * (`vite dev`). Optional: `WGW_MEET_MEASURE_PEOPLE` (default `6,10`),
 * `WGW_MEET_MEASURE_SETTLE_S` (default 20), `WGW_MEET_MEASURE_WINDOW_S`
 * (default 20), `WGW_MEET_MEASURE_TREES` (default `off,on`),
 * `WGW_MEET_MEASURE_MAX_LOAD` (wait before each call until this machine's
 * 1-minute load average is below it; ten browsers on one machine overload it,
 * and a call that starts right after another measures the leftover load), and
 * `WGW_MEET_MEASURE_OUT` for the JSON report (default
 * `test-results/meet-relay-tree`).
 *
 * The results from building #2562 are in
 * `.agents/specs/2561-meet-relay-tree/measurements-2562.md`.
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const PEOPLE = (process.env.WGW_MEET_MEASURE_PEOPLE ?? "6,10").split(",").map(Number);
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 20) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 20) * 1000;
const TREES = (process.env.WGW_MEET_MEASURE_TREES ?? "off,on").split(",") as ("off" | "on")[];
const MAX_LOAD = Number(process.env.WGW_MEET_MEASURE_MAX_LOAD ?? 0);
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-relay-tree");
const SPEAKER = "Hint 1";
const VIEWPORT = { width: 1440, height: 900 };

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

type TabTotals = {
  outBytes: number;
  encodeTime: number;
  inBytes: number;
  freezes: number;
  /** Height of the largest picture this tab receives. */
  inHeight: number;
};

/** Video totals over every live connection and every stream on this tab. */
async function tabTotals(page: Page): Promise<TabTotals> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const totals = { outBytes: 0, encodeTime: 0, inBytes: 0, freezes: 0, inHeight: 0 };
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.kind !== "video") return;
        if (r.type === "outbound-rtp") {
          totals.outBytes += Number(r.bytesSent ?? 0);
          totals.encodeTime += Number(r.totalEncodeTime ?? 0);
        }
        if (r.type === "inbound-rtp") {
          totals.inBytes += Number(r.bytesReceived ?? 0);
          totals.freezes += Number(r.freezeCount ?? 0);
          totals.inHeight = Math.max(totals.inHeight, Number(r.frameHeight ?? 0));
        }
      });
    }
    return totals;
  });
}

type Row = {
  tree: "off" | "on";
  people: number;
  relays: number;
  children: number;
  speakerOutKbps: number;
  speakerEncodeMsPerS: number;
  relayOutKbps: number;
  relayEncodeMsPerS: number;
  viewerInKbps: number;
  viewerHeights: number[];
  viewerFreezes: number;
  /** `relay-direct` frames children sent over the whole call (each one is a fallback). */
  fallbacks: string[];
  /** Camera-to-screen delay in ms over every frame, by how the viewer received it. */
  delay: Record<"direct" | "relayed", Delay | null>;
};

type Delay = {
  p50: number | null;
  p95: number | null;
  frames: number;
  viewers: number;
  /** Audio arrival p50 over the same viewers, in ms. */
  audioP50: number | null;
  /** Median over these viewers of (video p50 − audio p50): video behind audio, in ms. */
  lipSync: number | null;
};

function delayOf(samples: LatencySamples[]): Delay | null {
  if (samples.length === 0) return null;
  const video = samples.flatMap((s) => s.video);
  const audio = samples.flatMap((s) => s.audio);
  const offsets = samples
    .map((s) => {
      const v = percentile(s.video, 50);
      const a = percentile(s.audio, 50);
      return v === null || a === null ? null : v - a;
    })
    .filter((value): value is number => value !== null);
  return {
    p50: percentile(video, 50),
    p95: percentile(video, 95),
    frames: video.length,
    viewers: samples.length,
    audioP50: percentile(audio, 50),
    lipSync: percentile(offsets, 50),
  };
}

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const round = (value: number) => Math.round(value * 10) / 10;

async function measure(
  browser: Parameters<typeof openCallTab>[0],
  people: number,
  tree: "off" | "on",
): Promise<Row> {
  await setRelaySwitch(tree === "on");
  const users = [OWNER, ...(await hintUsers(people - 1))];
  const group = `e2e-relay-measure-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  // Setup and the calls before this one spend the admin account's budget; the call starts fresh.
  resetApiBudgetAfterSetup();
  const tabs: CallTab[] = [];
  try {
    for (const [index, user] of users.entries()) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(tree === "on")(context);
            // users[1] is "Hint 1", the speaker.
            await latencyInit(index === 1)(context);
          },
        }),
      );
    }
    await startCall(tabs).catch(async (error: unknown) => {
      // Keep what every tab showed, for the next run.
      fs.mkdirSync(OUT, { recursive: true });
      for (const [index, tab] of tabs.entries()) {
        await tab.page
          .screenshot({ path: path.join(OUT, `join-fail-${people}-${tree}-${index}.png`) })
          .catch(() => {});
      }
      throw error;
    });
    const speaker = tabs[1] as CallTab;
    const viewers = tabs.filter((tab) => tab !== speaker);
    for (const viewer of viewers) await cameraOff(viewer.page);
    // With the chat open the stage is narrow and fewer tiles get video.
    for (const tab of tabs) await closeCallChat(tab.page);
    // Pin first: with ten people the speaker's tile can start out of view, and
    // a tile out of view gets no video.
    for (const [index, viewer] of viewers.entries()) {
      await pinTile(viewer.page, SPEAKER).catch(async (error: unknown) => {
        fs.mkdirSync(OUT, { recursive: true });
        await viewer.page
          .screenshot({ path: path.join(OUT, `pin-fail-${people}-${tree}-${index}.png`) })
          .catch(() => {});
        throw error;
      });
    }
    for (const viewer of viewers) {
      await expect
        .poll(() => tilePlays(viewer.page, SPEAKER, "any"), {
          timeout: 120_000,
          message: `${viewer.user} plays the speaker`,
        })
        .toBe(true);
    }
    await speaker.page.waitForTimeout(SETTLE_MS);

    const plan = tree === "on" ? await treeState(speaker.page) : null;
    const relayIds = new Set(Object.keys(plan?.relays ?? {}));
    const ids = await Promise.all(tabs.map(async (tab) => (await treeState(tab.page))?.me ?? ""));
    const isRelay = (index: number) => relayIds.has(ids[index] ?? "");

    for (const viewer of viewers) await startLatencyProbe(viewer.page, SPEAKER);
    const before = await Promise.all(tabs.map((tab) => tabTotals(tab.page)));
    const startedAt = Date.now();
    await speaker.page.waitForTimeout(WINDOW_MS);
    const after = await Promise.all(tabs.map((tab) => tabTotals(tab.page)));
    const latency = await Promise.all(viewers.map((viewer) => stopLatencyProbe(viewer.page)));
    const sources = await Promise.all(
      viewers.map(async (viewer) => (await tileSource(viewer.page, SPEAKER)).source),
    );
    const by = (source: "direct" | "relayed") =>
      delayOf(latency.filter((_, index) => sources[index] === source));
    const seconds = (Date.now() - startedAt) / 1000;
    const rate = (index: number, pick: (totals: TabTotals) => number) =>
      (pick(after[index] as TabTotals) - pick(before[index] as TabTotals)) / seconds;
    const kbps = (index: number, pick: (totals: TabTotals) => number) =>
      (rate(index, pick) * 8) / 1000;

    const speakerIndex = 1;
    const viewerIndexes = tabs.map((_, index) => index).filter((index) => index !== speakerIndex);
    const relayIndexes = viewerIndexes.filter(isRelay);
    return {
      tree,
      people,
      relays: relayIds.size,
      children: Object.values(plan?.relays ?? {}).flat().length,
      speakerOutKbps: round(kbps(speakerIndex, (t) => t.outBytes)),
      speakerEncodeMsPerS: round(rate(speakerIndex, (t) => t.encodeTime) * 1000),
      relayOutKbps: round(mean(relayIndexes.map((i) => kbps(i, (t) => t.outBytes)))),
      relayEncodeMsPerS: round(mean(relayIndexes.map((i) => rate(i, (t) => t.encodeTime) * 1000))),
      viewerInKbps: round(mean(viewerIndexes.map((i) => kbps(i, (t) => t.inBytes)))),
      viewerHeights: viewerIndexes.map((i) => after[i]?.inHeight ?? 0),
      fallbacks: (await Promise.all(viewers.map((viewer) => relayFramesSent(viewer.page))))
        .flat()
        .filter((frame) => frame.includes('"t":"relay-direct"'))
        .map((frame) => /"why":"(\w+)"/.exec(frame)?.[1] ?? "?"),
      delay: { direct: by("direct"), relayed: by("relayed") },
      viewerFreezes: viewerIndexes.reduce(
        (total, i) => total + ((after[i]?.freezes ?? 0) - (before[i]?.freezes ?? 0)),
        0,
      ),
    };
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await setRelaySwitch(false);
    // Each tab joins a presence room per Team: old Teams would load the next call.
    await deleteTeam(group);
  }
}

test("relay tree off vs on, 6 and 10 people", async ({ browser }) => {
  test.setTimeout(PEOPLE.length * TREES.length * 600_000);
  const rows: Row[] = [];
  for (const people of PEOPLE) {
    for (const tree of TREES) {
      while (MAX_LOAD > 0 && (os.loadavg()[0] ?? 0) >= MAX_LOAD) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
      const row = await measure(browser, people, tree);
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "rows.json"), JSON.stringify(rows, null, 2));
  const table = [
    "| people | tree | relays / children | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.people} | ${r.tree} | ${r.relays} / ${r.children} | ${r.speakerOutKbps} | ${r.speakerEncodeMsPerS} | ${r.relayOutKbps || "–"} | ${r.relayEncodeMsPerS || "–"} | ${r.viewerInKbps} | ${r.viewerHeights.join(" ")} | ${r.viewerFreezes} | ${r.fallbacks.join(" ") || "0"} |`,
    ),
  ].join("\n");
  const ms = (value: number | null | undefined) =>
    value === null || value === undefined ? "–" : `${value}`;
  const delayRows = rows.flatMap((r) =>
    (["direct", "relayed"] as const).flatMap((source) => {
      const d = r.delay[source];
      if (!d) return [];
      return [
        `| ${r.people} | ${r.tree} | ${source} | ${d.viewers} | ${ms(d.p50)} | ${ms(d.p95)} | ${d.frames} | ${ms(d.audioP50)} | ${ms(d.lipSync)} |`,
      ];
    }),
  );
  const delayTable = [
    "| people | tree | video | viewers | delay p50 ms | delay p95 ms | frames | audio p50 ms | video behind audio ms |",
    "|---|---|---|---|---|---|---|---|---|",
    ...delayRows,
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "table.md"), `${table}\n\n${delayTable}\n`);
  console.log(table);
  console.log(delayTable);
  test.info().annotations.push({ type: "table", description: table });
  test.info().annotations.push({ type: "delay", description: delayTable });
});
