import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, resetApiBudgetAfterSetup, test } from "./helpers/live-test";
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
  setRoomCap,
  tilePlays,
  treeState,
} from "./helpers/meet-relay-tree";

/**
 * Manual measurement for #2562, skipped unless `WGW_MEET_MEASURE=1`: one
 * speaker ("Hint 1", the only camera on) pinned by everyone else, with 6 and
 * 10 people, the relay tree off and on. Per call it reports the speaker's
 * upload and encode time, the relays' upload and encode time, the height and
 * freezes the viewers see, and how many relays and children were planned.
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-relay-tree-measure.spec.ts
 *
 * "On" uses the development override, so the app must be a development build
 * (`vite dev`). Optional: `WGW_MEET_MEASURE_PEOPLE` (default `6,10`),
 * `WGW_MEET_MEASURE_SETTLE_S` (default 20), `WGW_MEET_MEASURE_WINDOW_S`
 * (default 20), and `WGW_MEET_MEASURE_OUT` for the JSON report (default
 * `test-results/meet-relay-tree`).
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const PEOPLE = (process.env.WGW_MEET_MEASURE_PEOPLE ?? "6,10").split(",").map(Number);
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 20) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 20) * 1000;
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
};

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const round = (value: number) => Math.round(value * 10) / 10;

async function measure(
  browser: Parameters<typeof openCallTab>[0],
  people: number,
  tree: "off" | "on",
): Promise<Row> {
  await setRelaySwitch(tree === "on");
  // The default room cap is below 10 on older servers; this call needs room for everyone.
  await setRoomCap(String(Math.max(people, 6)));
  const users = [OWNER, ...(await hintUsers(people - 1))];
  const group = `e2e-relay-measure-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  // Setup and the calls before this one spend the admin account's budget; the call starts fresh.
  resetApiBudgetAfterSetup();
  const tabs: CallTab[] = [];
  try {
    for (const user of users) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: relayTreeInit(tree === "on"),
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

    const before = await Promise.all(tabs.map((tab) => tabTotals(tab.page)));
    const startedAt = Date.now();
    await speaker.page.waitForTimeout(WINDOW_MS);
    const after = await Promise.all(tabs.map((tab) => tabTotals(tab.page)));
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
      viewerFreezes: viewerIndexes.reduce(
        (total, i) => total + ((after[i]?.freezes ?? 0) - (before[i]?.freezes ?? 0)),
        0,
      ),
    };
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await setRelaySwitch(false);
    await setRoomCap("");
    // Each tab joins a presence room per Team: old Teams would load the next call.
    await deleteTeam(group);
  }
}

test("relay tree off vs on, 6 and 10 people", async ({ browser }) => {
  test.setTimeout(PEOPLE.length * 2 * 360_000);
  const rows: Row[] = [];
  for (const people of PEOPLE) {
    for (const tree of ["off", "on"] as const) {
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
  fs.writeFileSync(path.join(OUT, "table.md"), `${table}\n`);
  console.log(table);
  test.info().annotations.push({ type: "table", description: table });
});
