import fs from "node:fs";
import path from "node:path";
import { expect, resetApiBudgetAfterSetup, test, type Browser } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import { clickCallButton, hintUsers, openCallTab, teamChannel } from "./helpers/meet-video-stats";
import {
  cameraOff,
  closeCallChat,
  deleteTeam,
  relayTreeInit,
  setRelaySwitch,
} from "./helpers/meet-relay-tree";
import { vp9DecodeInit, VIEWPORT } from "./helpers/meet-frames-call";
import { framesState, type FramesState } from "./helpers/meet-video-frames";
import { rendererThreadsMsPerS } from "./helpers/renderer-trace";

/**
 * Manual measurement, skipped unless `WGW_MEET_MEASURE=1`: what the frames
 * path costs the page's main thread with the frame channels in the codec
 * worker (#2807) and on the page, in a Chrome grid of 6 with 5 cameras.
 *
 * Each path is its own call on the same build: the page path is the
 * `wgw-frames-worker-links=off` switch. Everyone runs in a browser of their
 * own. After the settle time it traces the viewer without a camera and, when
 * there is one, a tab that relays, and reports per tab the renderer main
 * thread and the codec worker in ms of thread time per second, and the frames
 * per second it decoded.
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-frames-worker-measure.spec.ts
 *
 * Optional: `WGW_MEET_MEASURE_PATHS` (default `page,worker`),
 * `WGW_MEET_MEASURE_RUNS` (default 1), `WGW_MEET_MEASURE_SETTLE_S` (default 20),
 * `WGW_MEET_MEASURE_WINDOW_S` (default 15), `WGW_MEET_MEASURE_OUT`.
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const PATHS = (process.env.WGW_MEET_MEASURE_PATHS ?? "page,worker").split(",") as Path[];
const RUNS = Number(process.env.WGW_MEET_MEASURE_RUNS ?? 1);
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 20) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 15) * 1000;
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-frames-worker");
const PEOPLE = 6;
const CAMERAS = 5;
/** Same key as `FRAMES_WORKER_LINKS_SWITCH`. */
const SWITCH_KEY = "wgw-frames-worker-links";

type Path = "page" | "worker";

type Row = {
  path: Path;
  run: number;
  tab: string;
  role: "viewer" | "relay";
  workerLinks: boolean | null;
  mainMsPerS: number;
  workerMsPerS: number;
  /** Frames decoded per second over every sender this tab shows. */
  fps: number;
  senders: number;
  kids: number;
};

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });

function shownTotal(state: FramesState | null): number {
  return Object.values(state?.receiving ?? {}).reduce((sum, entry) => sum + entry.shown, 0);
}

async function traceTab(
  page: Parameters<typeof rendererThreadsMsPerS>[0],
): Promise<Pick<Row, "mainMsPerS" | "workerMsPerS" | "fps" | "senders">> {
  const before = await framesState(page);
  const startedAt = Date.now();
  const threads = await rendererThreadsMsPerS(page, WINDOW_MS);
  const after = await framesState(page);
  const seconds = (Date.now() - startedAt) / 1000;
  const worker = Object.entries(threads)
    .filter(([name]) => name.startsWith("DedicatedWorker"))
    .reduce((sum, [, ms]) => sum + ms, 0);
  return {
    mainMsPerS: threads.CrRendererMain ?? 0,
    workerMsPerS: Math.round(worker * 10) / 10,
    fps: Math.round(((shownTotal(after) - shownTotal(before)) / seconds) * 10) / 10,
    senders: Object.keys(after?.receiving ?? {}).length,
  };
}

async function measureCall(
  launch: () => Promise<Browser>,
  mode: Path,
  run: number,
): Promise<Row[]> {
  await setRelaySwitch(true);
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const group = `e2e-frames-worker-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  resetApiBudgetAfterSetup();
  const browsers: Browser[] = [];
  try {
    const tabs = [];
    for (const user of users) {
      const browser = await launch();
      browsers.push(browser);
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(true)(context);
            await vp9DecodeInit(true)(context);
            await context.addInitScript(
              ({ key, off }) => {
                if (off) localStorage.setItem(key, "off");
                else localStorage.removeItem(key);
              },
              { key: SWITCH_KEY, off: mode === "page" },
            );
          },
        }),
      );
    }
    for (const [index, tab] of tabs.entries())
      await clickCallButton(tab, index === 0 ? "Meet" : "Join");
    const viewer = tabs[tabs.length - 1];
    if (!viewer) throw new Error("no viewer");
    for (const tab of tabs.slice(CAMERAS)) await cameraOff(tab.page);
    for (const tab of tabs) await closeCallChat(tab.page);
    await expect
      .poll(async () => Object.keys((await framesState(viewer.page))?.receiving ?? {}).length, {
        timeout: 120_000,
        message: "the viewer decodes frames",
      })
      .toBeGreaterThan(0);
    await viewer.page.waitForTimeout(SETTLE_MS);

    const rows: Row[] = [];
    const row = async (tab: (typeof tabs)[number], role: Row["role"]) => {
      const state = await framesState(tab.page);
      rows.push({
        path: mode,
        run,
        tab: tab.user,
        role,
        workerLinks: state?.relaying.workerLinks ?? null,
        kids: state?.relaying.links.length ?? 0,
        ...(await traceTab(tab.page)),
      });
    };
    await row(viewer, "viewer");
    for (const tab of tabs.slice(0, -1)) {
      if (((await framesState(tab.page))?.relaying.links.length ?? 0) === 0) continue;
      await row(tab, "relay");
      break;
    }
    return rows;
  } finally {
    for (const browser of browsers) await browser.close().catch(() => {});
    await deleteTeam(group);
  }
}

function table(rows: readonly Row[]): string {
  const lines = [
    "| path | run | tab | role | worker links | main ms/s | codec worker ms/s | decoded fps | senders | relay kids |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.path} | ${r.run} | ${r.tab} | ${r.role} | ${r.workerLinks} | ${r.mainMsPerS} | ${r.workerMsPerS} | ${r.fps} | ${r.senders} | ${r.kids} |`,
    );
  }
  return lines.join("\n");
}

test("frames in the codec worker vs on the page: main thread in a grid of 6", async ({
  browser,
}) => {
  test.setTimeout(PATHS.length * RUNS * 600_000);
  const browserType = browser.browserType();
  const launch = () =>
    browserType.launch({
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
        "--mute-audio",
      ],
    });
  fs.mkdirSync(OUT, { recursive: true });
  const rows: Row[] = [];
  for (let run = 1; run <= RUNS; run += 1) {
    for (const mode of PATHS) {
      rows.push(...(await measureCall(launch, mode, run)));
      fs.writeFileSync(path.join(OUT, "rows.json"), JSON.stringify(rows, null, 2));
      fs.writeFileSync(path.join(OUT, "table.md"), table(rows));
    }
  }
  console.log(table(rows));
  test.info().annotations.push({ type: "table", description: table(rows) });
});
