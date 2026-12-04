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
  hybridInit,
  pinTile,
  relayTreeInit,
  relayFramesSent,
  setRelaySwitch,
  startFrameGaps,
  stopFrameGaps,
  tilePlays,
  tileSource,
  treeState,
  unpinTile,
  videoLinks,
} from "./helpers/meet-relay-tree";
import {
  latencyInit,
  percentile,
  startLatencyProbe,
  stopLatencyProbe,
  type LatencySamples,
} from "./helpers/meet-latency";

/**
 * Manual measurement for #2562 and #2566, skipped unless `WGW_MEET_MEASURE=1`:
 * one speaker ("Hint 1", the only camera on) pinned by everyone else. Modes:
 * `off` (no relay tree), `reencode` (tree on, every child re-encoded) and
 * `hybrid` (tree on, large tiles get the speaker's stream unchanged; Chromium).
 * Per call it reports the speaker's upload and encode time, the relays'
 * upload, encode and decode time, the height and freezes the viewers see, and
 * how many relays, children and forwarded children were planned. It also
 * reports the delay from the speaker's camera to each viewer's screen (p50
 * and p95; direct, re-encoded and forwarded), how far video runs behind the
 * speaker's audio there, and picture quality (PSNR against the test picture);
 * see `helpers/meet-latency.ts` for the method. With the tree on, it then
 * unpins and pins one relayed child's tile and reports the longest gap
 * without a new frame, and the time from asking to forward to the first
 * forwarded frame.
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-relay-tree-measure.spec.ts
 *
 * "On" uses the development override, so the app must be a development build
 * (`vite dev`). Optional: `WGW_MEET_MEASURE_PEOPLE` (default `6,10`),
 * `WGW_MEET_MEASURE_SETTLE_S` (default 20), `WGW_MEET_MEASURE_WINDOW_S`
 * (default 20), `WGW_MEET_MEASURE_MODES` (default `off,reencode,hybrid`),
 * `WGW_MEET_MEASURE_MAX_LOAD` (wait before each call until this machine's
 * 1-minute load average is below it; ten browsers on one machine overload it,
 * and a call that starts right after another measures the leftover load), and
 * `WGW_MEET_MEASURE_OUT` for the JSON report (default
 * `test-results/meet-relay-tree`).
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const PEOPLE = (process.env.WGW_MEET_MEASURE_PEOPLE ?? "6,10").split(",").map(Number);
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 20) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 20) * 1000;
type Mode = "off" | "reencode" | "hybrid";
const MODES = (process.env.WGW_MEET_MEASURE_MODES ?? "off,reencode,hybrid").split(",") as Mode[];
/** Viewers join with a still, tiny camera (`WGW_MEET_MEASURE_QUIET_VIEWERS=1`); see `latencyInit`. */
const QUIET = process.env.WGW_MEET_MEASURE_QUIET_VIEWERS === "1";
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
  decodeTime: number;
  inBytes: number;
  freezes: number;
  /** Height of the largest picture this tab receives. */
  inHeight: number;
};

/** Video totals over every live connection and every stream on this tab. */
async function tabTotals(page: Page): Promise<TabTotals> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const totals = {
      outBytes: 0,
      encodeTime: 0,
      decodeTime: 0,
      inBytes: 0,
      freezes: 0,
      inHeight: 0,
    };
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
          totals.decodeTime += Number(r.totalDecodeTime ?? 0);
          totals.freezes += Number(r.freezeCount ?? 0);
          totals.inHeight = Math.max(totals.inHeight, Number(r.frameHeight ?? 0));
        }
      });
    }
    return totals;
  });
}

/** How a viewer got the speaker's video. */
type Path = "direct" | "reencoded" | "forwarded";
const PATHS: Path[] = ["direct", "reencoded", "forwarded"];

type Row = {
  mode: Mode;
  people: number;
  relays: number;
  children: number;
  forwarded: number;
  speakerOutKbps: number;
  speakerEncodeMsPerS: number;
  relayOutKbps: number;
  relayEncodeMsPerS: number;
  relayDecodeMsPerS: number;
  viewerInKbps: number;
  viewerHeights: number[];
  viewerFreezes: number;
  /** `relay-direct` frames children sent over the whole call (each one is a fallback). */
  fallbacks: string[];
  /** Camera-to-screen delay in ms over every frame, by how the viewer received it. */
  delay: Record<Path, Delay | null>;
  /** Luma PSNR (dB) of the tile's lower half against the test picture, by path. */
  psnr: Record<Path, { p50: number | null; p5: number | null; samples: number } | null>;
  /** On relays: ms from asking to forward to each child's first forwarded frame. */
  firstForwardMs: number[];
  /** One relayed child unpins and pins the speaker: longest time without a new frame. */
  tileSwitch: { path: Path; shrinkGapMs: number; growGapMs: number } | null;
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
  mode: Mode,
): Promise<Row> {
  const tree = mode !== "off";
  await setRelaySwitch(tree);
  const users = [OWNER, ...(await hintUsers(people - 1))];
  const group = `e2e-relay-measure-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  // Setup and the calls before this one spend the admin account's budget; the call starts fresh.
  resetApiBudgetAfterSetup();
  const tabs: CallTab[] = [];
  let sampling = false;
  try {
    for (const [index, user] of users.entries()) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(tree)(context);
            await hybridInit(mode === "reencode")(context);
            // users[1] is "Hint 1", the speaker.
            await latencyInit(index === 1, { pattern: true, quietViewers: QUIET })(context);
          },
        }),
      );
    }
    await startCall(tabs).catch(async (error: unknown) => {
      // Keep what every tab showed, for the next run.
      fs.mkdirSync(OUT, { recursive: true });
      for (const [index, tab] of tabs.entries()) {
        await tab.page
          .screenshot({ path: path.join(OUT, `join-fail-${people}-${mode}-${index}.png`) })
          .catch(() => {});
      }
      throw error;
    });
    const speaker = tabs[1] as CallTab;
    // Diagnostics: each tab's relay slot, both ways, and this machine's load, every second.
    const slotSamples: Array<{ at: number; user: string; load: number; slots: unknown[] }> = [];
    sampling = true;
    const sampler = (async () => {
      while (sampling) {
        await Promise.all(
          tabs.map(async (tab) => {
            const links = await videoLinks(tab.page).catch(() => []);
            const slots = links
              .filter((link) => link.slot.in || link.slot.out?.frames)
              .map((link) => ({
                remote: link.remote,
                in: link.slot.in,
                out: link.slot.out,
                linkBps: link.linkBps,
              }));
            const load = Math.round((os.loadavg()[0] ?? 0) * 10) / 10;
            if (slots.length) slotSamples.push({ at: Date.now(), user: tab.user, load, slots });
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })();
    const viewers = tabs.filter((tab) => tab !== speaker);
    for (const [index, viewer] of viewers.entries()) {
      await cameraOff(viewer.page).catch(async (error: unknown) => {
        fs.mkdirSync(OUT, { recursive: true });
        await viewer.page
          .screenshot({ path: path.join(OUT, `camera-fail-${people}-${mode}-${index}.png`) })
          .catch(() => {});
        throw error;
      });
    }
    // With the chat open the stage is narrow and fewer tiles get video.
    for (const tab of tabs) await closeCallChat(tab.page);
    // Pin first: with ten people the speaker's tile can start out of view, and
    // a tile out of view gets no video.
    for (const [index, viewer] of viewers.entries()) {
      await pinTile(viewer.page, SPEAKER).catch(async (error: unknown) => {
        fs.mkdirSync(OUT, { recursive: true });
        await viewer.page
          .screenshot({ path: path.join(OUT, `pin-fail-${people}-${mode}-${index}.png`) })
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

    const plan = tree ? await treeState(speaker.page) : null;
    const forwarded = new Set(plan?.forwarded ?? []);
    const relayIds = new Set(Object.keys(plan?.relays ?? {}));
    const ids = await Promise.all(tabs.map(async (tab) => (await treeState(tab.page))?.me ?? ""));
    const isRelay = (index: number) => relayIds.has(ids[index] ?? "");

    for (const viewer of viewers) await startLatencyProbe(viewer.page, SPEAKER, { psnr: true });
    const before = await Promise.all(tabs.map((tab) => tabTotals(tab.page)));
    const startedAt = Date.now();
    await speaker.page.waitForTimeout(WINDOW_MS);
    const after = await Promise.all(tabs.map((tab) => tabTotals(tab.page)));
    const latency = await Promise.all(viewers.map((viewer) => stopLatencyProbe(viewer.page)));
    const sources = await Promise.all(
      viewers.map(async (viewer) => (await tileSource(viewer.page, SPEAKER)).source),
    );
    const viewerIds = await Promise.all(
      viewers.map(async (viewer) => (await treeState(viewer.page))?.me ?? ""),
    );
    const pathOf = (index: number): Path =>
      sources[index] !== "relayed"
        ? "direct"
        : forwarded.has(viewerIds[index] ?? "")
          ? "forwarded"
          : "reencoded";
    const by = (path: Path) => delayOf(latency.filter((_, index) => pathOf(index) === path));
    const psnrBy = (path: Path) => {
      const values = latency.filter((_, index) => pathOf(index) === path).flatMap((s) => s.psnr);
      if (values.length === 0) return null;
      return { p50: percentile(values, 50), p5: percentile(values, 5), samples: values.length };
    };
    const seconds = (Date.now() - startedAt) / 1000;
    const rate = (index: number, pick: (totals: TabTotals) => number) =>
      (pick(after[index] as TabTotals) - pick(before[index] as TabTotals)) / seconds;
    const kbps = (index: number, pick: (totals: TabTotals) => number) =>
      (rate(index, pick) * 8) / 1000;

    const firstForwardMs = (
      await Promise.all(tabs.filter((_, index) => isRelay(index)).map((tab) => treeState(tab.page)))
    ).flatMap((state) =>
      Object.values(state?.hybridStats?.kids ?? {})
        .map((kid) => kid.firstMs)
        .filter((ms): ms is number => typeof ms === "number"),
    );
    const fallbacks = (await Promise.all(viewers.map((viewer) => relayFramesSent(viewer.page))))
      .flat()
      .filter((frame) => frame.includes('"t":"relay-direct"'))
      .map((frame) => /"why":"(\w+)"/.exec(frame)?.[1] ?? "?");

    sampling = false;
    await sampler;
    // Every tab's tree state and relay frames, to explain a fallback afterwards.
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(
      path.join(OUT, `states-${people}-${mode}.json`),
      JSON.stringify(
        await Promise.all(
          tabs.map(async (tab) => ({
            user: tab.user,
            state: await treeState(tab.page),
            frames: await relayFramesSent(tab.page),
            slotSamples: slotSamples.filter((sample) => sample.user === tab.user),
            frameTimes: await tab.page.evaluate(
              () => (window as unknown as { __relayFrameTimes?: number[] }).__relayFrameTimes ?? [],
            ),
            hybridOwn: await tab.page.evaluate(() => {
              const tree = (
                window as unknown as {
                  __wgwRelayTree?: { host: { hybrid: () => { stats: () => unknown } | null } };
                }
              ).__wgwRelayTree;
              return tree?.host.hybrid()?.stats() ?? null;
            }),
          })),
        ),
        null,
        2,
      ),
    );

    // Tile size change: one relayed child (forwarded where there is one) shrinks and grows.
    let tileSwitch: Row["tileSwitch"] = null;
    const order = viewers
      .map((_, index) => index)
      .filter((index) => pathOf(index) !== "direct")
      .sort((a, b) => Number(pathOf(b) === "forwarded") - Number(pathOf(a) === "forwarded"));
    const switchIndex = order[0];
    if (switchIndex !== undefined) {
      const child = viewers[switchIndex] as CallTab;
      await startFrameGaps(child.page, SPEAKER);
      await unpinTile(child.page, SPEAKER);
      await child.page.waitForTimeout(5_000);
      const shrinkGapMs = await stopFrameGaps(child.page);
      await startFrameGaps(child.page, SPEAKER);
      await pinTile(child.page, SPEAKER);
      await child.page.waitForTimeout(5_000);
      const growGapMs = await stopFrameGaps(child.page);
      tileSwitch = { path: pathOf(switchIndex), shrinkGapMs, growGapMs };
    }

    const speakerIndex = 1;
    const viewerIndexes = tabs.map((_, index) => index).filter((index) => index !== speakerIndex);
    const relayIndexes = viewerIndexes.filter(isRelay);
    return {
      mode,
      people,
      relays: relayIds.size,
      children: Object.values(plan?.relays ?? {}).flat().length,
      forwarded: forwarded.size,
      speakerOutKbps: round(kbps(speakerIndex, (t) => t.outBytes)),
      speakerEncodeMsPerS: round(rate(speakerIndex, (t) => t.encodeTime) * 1000),
      relayOutKbps: round(mean(relayIndexes.map((i) => kbps(i, (t) => t.outBytes)))),
      relayEncodeMsPerS: round(mean(relayIndexes.map((i) => rate(i, (t) => t.encodeTime) * 1000))),
      relayDecodeMsPerS: round(mean(relayIndexes.map((i) => rate(i, (t) => t.decodeTime) * 1000))),
      viewerInKbps: round(mean(viewerIndexes.map((i) => kbps(i, (t) => t.inBytes)))),
      viewerHeights: viewerIndexes.map((i) => after[i]?.inHeight ?? 0),
      fallbacks,
      delay: { direct: by("direct"), reencoded: by("reencoded"), forwarded: by("forwarded") },
      psnr: {
        direct: psnrBy("direct"),
        reencoded: psnrBy("reencoded"),
        forwarded: psnrBy("forwarded"),
      },
      firstForwardMs,
      tileSwitch,
      viewerFreezes: viewerIndexes.reduce(
        (total, i) => total + ((after[i]?.freezes ?? 0) - (before[i]?.freezes ?? 0)),
        0,
      ),
    };
  } finally {
    sampling = false;
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await setRelaySwitch(false);
    // Each tab joins a presence room per Team: old Teams would load the next call.
    await deleteTeam(group);
  }
}

test("relay tree: off, re-encoded and hybrid", async ({ browser }) => {
  test.setTimeout(PEOPLE.length * MODES.length * 600_000);
  const rows: Row[] = [];
  for (const people of PEOPLE) {
    for (const mode of MODES) {
      while (MAX_LOAD > 0 && (os.loadavg()[0] ?? 0) >= MAX_LOAD) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
      const load = Math.round((os.loadavg()[0] ?? 0) * 10) / 10;
      const row = await measure(browser, people, mode);
      rows.push(row);
      console.log(JSON.stringify({ load, ...row }));
    }
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "rows.json"), JSON.stringify(rows, null, 2));
  const ms = (value: number | null | undefined) =>
    value === null || value === undefined ? "–" : `${value}`;
  const table = [
    "| people | mode | relays / children / forwarded | speaker up kbps | speaker encode ms/s | relay up kbps | relay encode ms/s | relay decode ms/s | viewer in kbps | viewer heights | freezes | fallbacks |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.people} | ${r.mode} | ${r.relays} / ${r.children} / ${r.forwarded} | ${r.speakerOutKbps} | ${r.speakerEncodeMsPerS} | ${r.relayOutKbps || "–"} | ${r.relayEncodeMsPerS || "–"} | ${r.relayDecodeMsPerS || "–"} | ${r.viewerInKbps} | ${r.viewerHeights.join(" ")} | ${r.viewerFreezes} | ${r.fallbacks.join(" ") || "0"} |`,
    ),
  ].join("\n");
  const delayTable = [
    "| people | mode | path | viewers | delay p50 ms | delay p95 ms | frames | audio p50 ms | video behind audio ms | PSNR p50 dB | PSNR p5 dB |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.flatMap((r) =>
      PATHS.flatMap((p) => {
        const d = r.delay[p];
        const q = r.psnr[p];
        if (!d && !q) return [];
        return [
          `| ${r.people} | ${r.mode} | ${p} | ${d?.viewers ?? 0} | ${ms(d?.p50)} | ${ms(d?.p95)} | ${d?.frames ?? 0} | ${ms(d?.audioP50)} | ${ms(d?.lipSync)} | ${ms(q?.p50)} | ${ms(q?.p5)} |`,
        ];
      }),
    ),
  ].join("\n");
  const switchTable = [
    "| people | mode | first forwarded frame ms (relays) | tile switch path | shrink gap ms | grow gap ms |",
    "|---|---|---|---|---|---|",
    ...rows
      .filter((r) => r.mode !== "off")
      .map(
        (r) =>
          `| ${r.people} | ${r.mode} | ${r.firstForwardMs.join(" ") || "–"} | ${r.tileSwitch?.path ?? "–"} | ${ms(r.tileSwitch?.shrinkGapMs)} | ${ms(r.tileSwitch?.growGapMs)} |`,
      ),
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "table.md"), `${table}\n\n${delayTable}\n\n${switchTable}\n`);
  console.log(table);
  console.log(delayTable);
  console.log(switchTable);
  test.info().annotations.push({ type: "table", description: table });
  test.info().annotations.push({ type: "delay", description: delayTable });
  test.info().annotations.push({ type: "switch", description: switchTable });
});
