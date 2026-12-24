import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./helpers/live-test";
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
  deleteTeam,
  pinTile,
  relayTreeInit,
  setRelaySwitch,
  tilePlays,
  treeState,
} from "./helpers/meet-relay-tree";
import { framesState, smallTreeInit } from "./helpers/meet-video-frames";
import { phoneCallButton } from "./helpers/meet-android-phone";
import { costInit, PageCost, traceSummary, type WindowCost } from "./helpers/meet-page-cost";

/**
 * What a 10-person call costs one page of the app, on one Mac, with Chrome's
 * CPU slowdown as a stand-in for a weak phone. A measurement, not a check: it
 * writes numbers to compare two builds (or the app with the bare lab page).
 *
 * The subject ("Hint 1") has camera and mic on. Scenario `send` (default):
 * the 9 others turn camera and mic off and pin the subject, so it sends RTP to
 * 9 and frames to the relay tree, like the bare page's sender. Scenario
 * `grid`: the 9 others keep their (fake) cameras on, mic off, so the subject
 * also shows 9 tiles.
 *
 * Per CPU slowdown in WGW_MEET_CALL_COST_RATES (default 1,4,6): main-thread
 * busy time, script/layout/style time, long tasks, React commits, getStats
 * calls, timer and animation-frame callbacks, video elements (decoded size
 * against shown size, fps). Then, at the profile rate (default 4): which
 * components render, a CPU profile (source positions; map them with the
 * build's source maps), a short trace (busy time per thread, main-thread
 * event kinds) and GPU-heavy styles.
 *
 *   WGW_MEET_CALL_COST=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-call-cost-measure.spec.ts
 *
 * Serve a production build that keeps the dev hooks (`define:
 * { "import.meta.env.DEV": "true" }`) so the relay tree's dev keys work.
 * Options: WGW_MEET_CALL_COST_SCENARIO=send|grid, WGW_MEET_CALL_COST_BEACON=1
 * (stats beacon in memory on the subject, off by default), _OTHERS (9), _KICK_IN
 * (relay tree above this many viewers, 2), _WINDOW_MS (30000),
 * _OUT (JSON path), _HEAP_MS (extra run that samples the heap every 30 s).
 */

const RUN = process.env.WGW_MEET_CALL_COST === "1";
const env = (key: string, fallback: string) => process.env[`WGW_MEET_CALL_COST_${key}`] ?? fallback;
const SCENARIO = env("SCENARIO", "send");
const BEACON = env("BEACON", "0") === "1";
const RATES = env("RATES", "1,4,6").split(",").map(Number);
const PROFILE_RATE = Number(env("PROFILE_RATE", "4"));
const WINDOW_MS = Number(env("WINDOW_MS", "30000"));
const SETTLE_MS = Number(env("SETTLE_MS", "10000"));
const HEAP_MS = Number(env("HEAP_MS", "0"));
const OUT = env("OUT", path.join("test-results", "meet-call-cost.json"));
const SUBJECT = "Hint 1";
const OTHERS = Number(env("OTHERS", "9"));
const KICK_IN = Number(env("KICK_IN", "2"));
const VIEWPORT = { width: 1280, height: 800 };
/** The relay tree and frames (1) or plain RTP like a release build (0). */
const RELAY = env("RELAY", "1") === "1";
/** Fake camera frame rate. Default 30; lower it when ten full app tabs overload one Mac. */
const FAKE_FPS = Number(env("FAKE_FPS", "30"));
/** The other tabs' window: small windows decode the same streams for less paint. */
const OTHERS_VIEWPORT = env("OTHERS_SMALL", "0") === "1" ? { width: 640, height: 400 } : VIEWPORT;

test.skip(!RUN, "manual measurement: set WGW_MEET_CALL_COST=1");
test.describe.configure({ mode: "serial" });
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", `--use-fake-device-for-media-stream=fps=${FAKE_FPS}`],
  },
});

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

async function micOff(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: "Disable audio" })
    .first()
    .evaluate((node) => (node as HTMLButtonElement).click());
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

function row(window: WindowCost): Record<string, unknown> {
  const shown = window.videos.filter((video) => video.onScreen);
  return {
    rate: window.rate,
    taskMsPerS: window.taskMsPerS,
    scriptMsPerS: window.scriptMsPerS,
    layoutMsPerS: window.layoutMsPerS,
    styleMsPerS: window.styleMsPerS,
    longTaskMsPerS: window.longTaskMsPerS,
    ...window.perS,
    videos: `${shown.length} shown / ${window.videos.length}`,
    heapMb: window.heapMb,
  };
}

test("a 10-person call: what it costs the subject's page", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "CDP counters");
  test.skip(!!process.env.WGW_MEET_CALL_COST_BARE_URL, "the bare page run only");
  test.setTimeout(30 * 60_000 + HEAP_MS);
  await setRelaySwitch(RELAY);
  const users = [OWNER, ...(await hintUsers(OTHERS))];
  const group = `e2e-call-cost-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  const t0 = Date.now();
  const mark = (what: string) =>
    console.log(`call-cost +${Math.round((Date.now() - t0) / 1000)}s ${what}`);
  try {
    for (const [index, user] of users.entries()) {
      mark(`open ${user}`);
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: index === 1 ? VIEWPORT : OTHERS_VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(RELAY)(context);
            if (RELAY) await smallTreeInit(KICK_IN)(context);
            if (index !== 1) return;
            await costInit(context);
            if (BEACON) {
              await context.addInitScript(() =>
                localStorage.setItem("wgw.dev.meetStatsBeacon", "memory"),
              );
            }
          },
        }),
      );
    }
    const subject = tabs[1] as CallTab;
    const others = tabs.filter((tab) => tab !== subject);
    // Small windows open the channel list over the call buttons: click them directly.
    if (OTHERS_VIEWPORT === VIEWPORT) await startCall(tabs);
    else {
      for (const [index, tab] of tabs.entries()) {
        await phoneCallButton(tab.page, index === 0 ? "Meet" : "Join");
        mark(`joined ${tab.user}`);
      }
    }
    for (const other of others) {
      await micOff(other.page);
      if (SCENARIO === "send") await cameraOff(other.page);
    }
    if (SCENARIO === "send") {
      for (const other of others) {
        await expect
          .poll(() => tilePlays(other.page, SUBJECT, "any"), {
            timeout: 90_000,
            message: `${other.user} plays the subject`,
          })
          .toBe(true);
        await pinTile(other.page, SUBJECT);
      }
      if (RELAY) {
        await expect
          .poll(async () => (await framesState(subject.page))?.sending?.targets.length ?? 0, {
            timeout: 90_000,
            message: "the subject sends frames to a relay",
          })
          .toBeGreaterThan(0);
      }
    }
    mark("in call, measuring");
    const cost = await PageCost.attach(subject.page);
    await subject.page.waitForTimeout(SETTLE_MS);
    const windows: WindowCost[] = [];
    for (const rate of RATES) {
      await cost.throttle(rate);
      await subject.page.waitForTimeout(SETTLE_MS);
      windows.push(await cost.window(rate, WINDOW_MS));
      test.info().annotations.push({
        type: `window ${rate}x`,
        description: JSON.stringify(row(windows.at(-1) as WindowCost)),
      });
    }
    await cost.throttle(PROFILE_RATE);
    await subject.page.waitForTimeout(SETTLE_MS);
    const renders = await cost.renders(10_000);
    const profile = await cost.profile(15_000);
    // A trace of every process; the subject's renderer is the one with our mark.
    await browser.startTracing(subject.page, {
      categories: [
        "devtools.timeline",
        "toplevel",
        "blink.user_timing",
        "disabled-by-default-devtools.timeline",
      ],
    });
    await subject.page.evaluate(() => performance.mark("call-cost-subject"));
    const traceSeconds = 8;
    await subject.page.waitForTimeout(traceSeconds * 1000);
    const traceJson = (await browser.stopTracing()).toString("utf8");
    const markPid =
      (JSON.parse(traceJson).traceEvents as Array<{ name?: string; pid?: number }>).find(
        (event) => event.name === "call-cost-subject",
      )?.pid ?? null;
    const trace = traceSummary(traceJson, markPid, traceSeconds);
    const css = await cost.heavyCss();
    await cost.throttle(1);
    const heap: Array<[number, number]> = [];
    for (let at = 0; at < HEAP_MS; at += 30_000) {
      await subject.page.waitForTimeout(30_000);
      const metrics = (await cost.cdp.send("Performance.getMetrics")).metrics;
      const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
      heap.push([at + 30_000, Math.round((used / 1048576) * 10) / 10]);
    }
    const plan = await treeState(subject.page);
    const frames = await framesState(subject.page);
    const result = {
      scenario: SCENARIO,
      relay: RELAY,
      fakeFps: FAKE_FPS,
      beacon: BEACON,
      baseURL: test.info().project.use.baseURL,
      windows,
      renders,
      profile,
      trace,
      css,
      heap,
      sending: frames?.sending ?? null,
      relays: plan ? Object.keys(plan.relays).length : 0,
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    test.info().annotations.push({ type: "out", description: OUT });
  } finally {
    for (const tab of tabs) {
      await tab.page
        .getByRole("button", { name: "Leave" })
        .first()
        .click({ timeout: 3000 })
        .catch(() => {});
    }
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});

/**
 * The same counters on the bare lab's sender page (`tools/meet-bare`, #2965),
 * for comparison. Start its server and bots first, then point
 * WGW_MEET_CALL_COST_BARE_URL at the sender, for example
 * `http://127.0.0.1:5288/?role=sender&room=lab&n=9&variants=2&secs=600&auto=1`.
 */
test("the bare lab sender page under the same counters", async ({ browser, browserName }) => {
  const url = process.env.WGW_MEET_CALL_COST_BARE_URL;
  test.skip(!url || browserName !== "chromium", "set WGW_MEET_CALL_COST_BARE_URL");
  test.setTimeout(20 * 60_000);
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.grantPermissions(["camera", "microphone"]);
  await costInit(context);
  try {
    const page = await context.newPage();
    await page.goto(url as string);
    // Peers connect and the frames encoder starts.
    await page.waitForTimeout(Number(env("BARE_WARMUP_MS", "40000")));
    const cost = await PageCost.attach(page);
    const windows: WindowCost[] = [];
    for (const rate of RATES) {
      await cost.throttle(rate);
      await page.waitForTimeout(SETTLE_MS);
      windows.push(await cost.window(rate, WINDOW_MS));
    }
    await cost.throttle(PROFILE_RATE);
    await page.waitForTimeout(SETTLE_MS);
    const profile = await cost.profile(15_000);
    await browser.startTracing(page, {
      categories: ["devtools.timeline", "toplevel", "blink.user_timing"],
    });
    await page.evaluate(() => performance.mark("call-cost-subject"));
    await page.waitForTimeout(8000);
    const traceJson = (await browser.stopTracing()).toString("utf8");
    const markPid =
      (JSON.parse(traceJson).traceEvents as Array<{ name?: string; pid?: number }>).find(
        (event) => event.name === "call-cost-subject",
      )?.pid ?? null;
    await cost.throttle(1);
    const result = { bare: url, windows, profile, trace: traceSummary(traceJson, markPid, 8) };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await context.close();
  }
});
