import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserServer,
  type Page,
} from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import { cameraOff, deleteTeam } from "./helpers/meet-relay-tree";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";

/**
 * Reconnect after a network stall (#2937), on one Mac. One person's network
 * is cut for about 70 s: its browser's network service process is paused
 * (SIGSTOP), so no UDP and no HTTP get through while the page itself keeps
 * running, as on a phone whose Wi-Fi stalls. The server drops it from the
 * roster after 60 s and the others close their links to it. When the network
 * comes back, every link between it and the others must come back by itself,
 * without a reload. `WGW_MEET_STALL_MODE=browser` pauses the whole browser
 * instead (the page's timers stop too).
 *
 * Before #2937 some rebuilt links stayed in ICE `checking` for good: the
 * rejoined peer read offers, answers and candidates that its old connections
 * had left in the mailbox and applied them to the new ones.
 *
 *   WGW_MEET_STALL=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-reconnect-after-stall.spec.ts
 *
 * Serve a production build (ten tabs on the dev server are too slow).
 * `WGW_MEET_STALL_PEOPLE` (default 8) people, `WGW_MEET_STALL_PAUSE_S` (default 70)
 * the pause, `WGW_MEET_STALL_LIMIT_S` (default 20) how long the links may take to
 * come back after the resume, `WGW_MEET_STALL_BASELINE=1` records a main build
 * without asserting, `WGW_MEET_STALL_OUT` the JSON result, `WGW_MEET_STALL_LOGS`
 * a folder for each tab's `[rtc]` console log.
 */

const RUN = process.env.WGW_MEET_STALL === "1";
const BASELINE = process.env.WGW_MEET_STALL_BASELINE === "1";
const PEOPLE = Number(process.env.WGW_MEET_STALL_PEOPLE ?? 8);
const PAUSE_MS = Number(process.env.WGW_MEET_STALL_PAUSE_S ?? 70) * 1000;
const LIMIT_MS = Number(process.env.WGW_MEET_STALL_LIMIT_S ?? 20) * 1000;
/** How long to watch after the resume when the links do not come back (baseline). */
const WATCH_MS = Math.max(LIMIT_MS, 60_000);
const OUT =
  process.env.WGW_MEET_STALL_OUT ?? path.join("test-results", "meet-reconnect-after-stall.json");
const LOGS = process.env.WGW_MEET_STALL_LOGS;
const MODE = process.env.WGW_MEET_STALL_MODE === "browser" ? "browser" : "network";
const VIEWPORT = { width: 1280, height: 800 };
const MEDIA_ARGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];

test.skip(!RUN, "manual e2e: set WGW_MEET_STALL=1");
test.describe.configure({ mode: "serial" });
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: { args: MEDIA_ARGS },
});

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

/** Every process under `pid`, the browser itself first. */
function processTree(pid: number): number[] {
  const all = [pid];
  for (let index = 0; index < all.length; index += 1) {
    let out = "";
    try {
      out = execFileSync("pgrep", ["-P", String(all[index])], { encoding: "utf8" });
    } catch {
      continue;
    }
    for (const line of out.split("\n")) {
      const child = Number(line.trim());
      if (child > 0 && !all.includes(child)) all.push(child);
    }
  }
  return all;
}

/** The processes to pause: the network service only, or the whole browser. */
function stallTargets(browserPid: number): number[] {
  const all = processTree(browserPid);
  if (MODE === "browser") return all;
  const network = all.filter((pid) => {
    try {
      const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
      });
      return command.includes("--utility-sub-type=network.mojom.NetworkService");
    } catch {
      return false;
    }
  });
  if (network.length === 0) throw new Error("no network service process found");
  return network;
}

function signal(pids: readonly number[], name: "SIGSTOP" | "SIGCONT"): void {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      // A helper process that already exited.
    }
  }
}

type LinkCount = { media: number; connected: number; states: string[] };

/** The tab's Meet connections (the ones with media transceivers), not the presence links. */
async function meetLinks(page: Page): Promise<LinkCount> {
  return page.evaluate(() => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const live = all.filter(
      (pc) => pc.connectionState !== "closed" && pc.getTransceivers().length > 0,
    );
    return {
      media: live.length,
      connected: live.filter((pc) => pc.connectionState === "connected").length,
      states: live.map((pc) => `${pc.connectionState}/${pc.iceConnectionState}`),
    };
  });
}

async function allUp(tabs: readonly CallTab[]): Promise<{ up: boolean; per: LinkCount[] }> {
  const per = await Promise.all(tabs.map((tab) => meetLinks(tab.page)));
  const up = per.every((count) => count.connected === tabs.length - 1);
  return { up, per };
}

function keepRtcLog(tab: CallTab, name: string, started: number): void {
  if (!LOGS) return;
  fs.mkdirSync(LOGS, { recursive: true });
  const file = path.join(LOGS, `${name}.log`);
  tab.page.on("console", (message) => {
    const text = message.text();
    if (!text.startsWith("[rtc][meet]")) return;
    fs.appendFileSync(file, `${((Date.now() - started) / 1000).toFixed(2)} ${text}\n`);
  });
}

test("every link comes back after one person's network stalls for a minute (#2937)", async ({
  browser,
}) => {
  test.setTimeout(PAUSE_MS + WATCH_MS + 300_000);
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const group = `e2e-stall-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  // The paused person runs in a browser of its own, so SIGSTOP stops only it.
  const server: BrowserServer = await chromium.launchServer({ args: MEDIA_ARGS });
  const victimBrowser: Browser = await chromium.connect(server.wsEndpoint());
  const started = Date.now();
  const tabs: CallTab[] = [];
  try {
    for (const [index, user] of users.entries()) {
      const tab = await openCallTab(index === 1 ? victimBrowser : browser, user, channelId, {
        viewport: VIEWPORT,
        beforeOpen: (context) => setRtcTestOverrides(context, { debug: true, forceRelay: false }),
      });
      keepRtcLog(tab, index === 1 ? `victim-${user}` : user, started);
      tabs.push(tab);
    }
    const victim = tabs[1] as CallTab;
    await startCall(tabs);
    // Two cameras stay on (one of them the victim's); links matter here, not video load.
    for (const [index, tab] of tabs.entries()) if (index > 1) await cameraOff(tab.page);
    await expect
      .poll(async () => (await allUp(tabs)).up, {
        timeout: 120_000,
        intervals: [1000],
        message: "every link is up before the stall",
      })
      .toBe(true);

    const pids = stallTargets(server.process().pid ?? 0);
    const pausedAt = Date.now();
    signal(pids, "SIGSTOP");
    const others = tabs.filter((tab) => tab !== victim);
    // The others' links to the victim drop while it is paused.
    let othersDown = false;
    while (Date.now() - pausedAt < PAUSE_MS) {
      await others[0]?.page.waitForTimeout(5000);
      const counts = await Promise.all(others.map((tab) => meetLinks(tab.page)));
      if (counts.every((count) => count.connected < PEOPLE - 1)) othersDown = true;
    }
    signal(pids, "SIGCONT");
    const resumedAt = Date.now();

    const samples: { s: number; per: LinkCount[] }[] = [];
    let backAfterMs: number | null = null;
    while (Date.now() - resumedAt < WATCH_MS) {
      const state = await allUp(tabs);
      samples.push({ s: Math.round((Date.now() - resumedAt) / 100) / 10, per: state.per });
      if (state.up) {
        backAfterMs = Date.now() - resumedAt;
        break;
      }
      await others[0]?.page.waitForTimeout(1000);
    }
    // Still up a little later: no link that only flickered.
    let stable: boolean | null = null;
    if (backAfterMs !== null) {
      await others[0]?.page.waitForTimeout(10_000);
      stable = (await allUp(tabs)).up;
    }
    const result = {
      build: BASELINE ? "main" : "branch",
      mode: MODE,
      people: PEOPLE,
      pauseS: Math.round((resumedAt - pausedAt) / 1000),
      othersDropped: othersDown,
      backAfterS: backAfterMs === null ? null : Math.round(backAfterMs / 100) / 10,
      stable10s: stable,
      reloads: 0,
      last: samples.at(-1),
      samples: samples.filter((_, index) => index % 5 === 0),
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    test.info().annotations.push({ type: "result", description: JSON.stringify(result) });
    if (BASELINE) return;
    expect(othersDown, "the others' links to the paused person dropped").toBe(true);
    expect(backAfterMs, "every link is back without a reload").not.toBeNull();
    expect(backAfterMs ?? Infinity).toBeLessThanOrEqual(LIMIT_MS);
    expect(stable, "the links stay up").toBe(true);
  } finally {
    signal(processTree(server.process().pid ?? 0), "SIGCONT");
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await victimBrowser.close().catch(() => {});
    await server.close().catch(() => {});
  }
});
