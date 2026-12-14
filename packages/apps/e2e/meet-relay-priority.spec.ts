import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  clickCallButton,
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  cameraOff,
  deleteTeam,
  relayTreeInit,
  setRelaySwitch,
  treeState,
} from "./helpers/meet-relay-tree";
import { framesState, freezeReport, pageNow, startFreezeWatch } from "./helpers/meet-video-frames";

/**
 * Relay priority (#2816), on one Mac: 10 people, 7 cameras on, one of them a
 * phone (mobile user agent, coarse pointer) that speaks; the other nine keep
 * their microphones off. The six desktop cameras join first and take the
 * relays at the production kick-in (4). Then the phone turns its camera on.
 *
 * Before #2816 every relay already served a desktop camera, so the phone got
 * `relay-cap` false from all nine and sent its video to each of them itself.
 * With the priority, relays give way to it: it gets at least one relay, and
 * its viewers show it at a higher frame rate. Run it once against a main build
 * (`WGW_MEET_PRIORITY_BASELINE=1`: records, does not assert the relay) and
 * once against the branch, on the same stack.
 *
 *   WGW_MEET_PRIORITY=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-relay-priority.spec.ts
 *
 * Serve a production build that keeps the dev hooks (`define:
 * { "import.meta.env.DEV": "true" }`): ten tabs on the dev server are too slow.
 * `WGW_MEET_PRIORITY_SETTLE_S` (default 25) and `WGW_MEET_PRIORITY_WINDOW_S`
 * (default 30) set the wait after the phone's camera turns on and the measured
 * window; `WGW_MEET_PRIORITY_OUT` the JSON result file.
 */

const RUN = process.env.WGW_MEET_PRIORITY === "1";
const BASELINE = process.env.WGW_MEET_PRIORITY_BASELINE === "1";
const SETTLE_MS = Number(process.env.WGW_MEET_PRIORITY_SETTLE_S ?? 25) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_PRIORITY_WINDOW_S ?? 30) * 1000;
const OUT =
  process.env.WGW_MEET_PRIORITY_OUT ?? path.join("test-results", "meet-relay-priority.json");
const PHONE = "Hint 1";
const VIEWPORT = { width: 1280, height: 800 };
/** Desktop people with their camera on, besides the phone: 7 cameras in all. */
const DESKTOP_CAMERAS = 6;

test.skip(!RUN, "manual e2e: set WGW_MEET_PRIORITY=1");
test.describe.configure({ mode: "serial" });
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream=fps=30"],
  },
});

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

function note(type: string, value: unknown): void {
  test.info().annotations.push({ type, description: JSON.stringify(value) });
}

/** Before the page opens: every remote tile on one page, so each camera has 9 viewers. */
async function allTilesInit(context: CallTab["context"]): Promise<void> {
  await context.addInitScript(() => localStorage.setItem("wgw.dev.meetVisibleTiles", "9"));
}

/** Before the page opens: a phone, as the page sees it (user agent and a coarse pointer). */
async function phoneInit(context: CallTab["context"]): Promise<void> {
  await context.addInitScript(() => {
    const agent =
      "Mozilla/5.0 (Linux; Android 14; SM-A236B) AppleWebKit/537.36 (KHTML, like Gecko) " +
      "Chrome/131.0.0.0 Mobile Safari/537.36";
    Object.defineProperty(Navigator.prototype, "userAgent", { get: () => agent });
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => {
      const list = original(query);
      const fine = /\(\s*pointer\s*:\s*fine\s*\)/.test(query);
      const coarse = /\(\s*pointer\s*:\s*coarse\s*\)/.test(query);
      if (!fine && !coarse) return list;
      return new Proxy(list, {
        get: (target, key) => (key === "matches" ? coarse : Reflect.get(target, key, target)),
      });
    };
  });
}

async function micOff(page: CallTab["page"]): Promise<void> {
  await page.getByRole("button", { name: "Disable audio" }).click();
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

async function cameraOn(page: CallTab["page"]): Promise<void> {
  await page.getByRole("button", { name: "Enable video" }).click();
  await page.getByRole("button", { name: "Disable video" }).waitFor({ timeout: 15_000 });
}

/** Relay ids every sender in the call planned, by sender id. */
async function allPlans(tabs: CallTab[]): Promise<Record<string, string[]>> {
  const plans: Record<string, string[]> = {};
  for (const tab of tabs) {
    const state = await treeState(tab.page);
    if (state?.me) plans[state.me] = Object.keys(state.relays);
  }
  return plans;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

test("a speaking phone gets a relay when desktop cameras took them all (#2816)", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  await setRelaySwitch(true);
  const users = [OWNER, ...(await hintUsers(9))];
  const group = `e2e-prio-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  try {
    for (const [index, user] of users.entries()) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(true)(context);
            await allTilesInit(context);
            if (index === 1) await phoneInit(context);
          },
        }),
      );
    }
    const phone = tabs[1] as CallTab;
    const cameras = tabs.slice(2, 2 + DESKTOP_CAMERAS);
    const viewers = tabs.filter((tab) => tab !== phone);
    await startCall(tabs);
    // The phone's camera waits until the desktop cameras have their trees.
    await cameraOff(phone.page);
    for (const tab of tabs) {
      if (tab !== phone) await micOff(tab.page);
      if (tab !== phone && !cameras.includes(tab)) await cameraOff(tab.page);
    }
    await expect
      .poll(
        async () =>
          Object.values(await allPlans(cameras)).filter((relays) => relays.length > 0).length,
        { timeout: 120_000, intervals: [2000], message: "the desktop cameras plan relay trees" },
      )
      .toBeGreaterThanOrEqual(4);
    const taken = await allPlans(tabs);
    note("plans before the phone's camera", taken);

    await cameraOn(phone.page);
    await phone.page.waitForTimeout(SETTLE_MS);
    for (const viewer of viewers) await startFreezeWatch(viewer.page, PHONE);
    const from = await Promise.all(viewers.map((viewer) => pageNow(viewer.page)));
    const relaysSeen: number[] = [];
    const priorities: unknown[] = [];
    for (let at = 0; at < WINDOW_MS; at += 5000) {
      await phone.page.waitForTimeout(5000);
      const state = await treeState(phone.page);
      relaysSeen.push(Object.keys(state?.relays ?? {}).length);
      priorities.push((state as { priority?: unknown } | null)?.priority ?? null);
    }
    const reports = await Promise.all(
      viewers.map((viewer, index) => freezeReport(viewer.page, from[index])),
    );
    const phoneState = await treeState(phone.page);
    const result = {
      build: BASELINE ? "main" : "branch",
      settleS: SETTLE_MS / 1000,
      windowS: WINDOW_MS / 1000,
      phoneRelays: relaysSeen,
      phonePlan: phoneState?.relays ?? {},
      phonePriority: priorities.at(-1),
      phoneFrames: (await framesState(phone.page))?.sending ?? null,
      plansAfter: await allPlans(tabs),
      viewerFps: reports.map((report) => Math.round(report.fps * 10) / 10),
      viewerFreezes: reports.map((report) => report.freezes),
      fpsMedian: Math.round(median(reports.map((report) => report.fps)) * 10) / 10,
      freezesTotal: reports.reduce((sum, report) => sum + report.freezes, 0),
    };
    note("result", result);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    if (!BASELINE) {
      expect(Math.max(...relaysSeen), "the phone has at least one relay").toBeGreaterThanOrEqual(1);
    }
  } finally {
    for (const tab of tabs) await clickCallButton(tab, "Leave").catch(() => {});
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});
