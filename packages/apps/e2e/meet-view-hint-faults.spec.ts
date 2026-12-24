import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import { phoneCallButton } from "./helpers/meet-android-phone";
import { deleteTeam } from "./helpers/meet-relay-tree";
import {
  hintUsers,
  linkBetween,
  linkStats,
  openCallTab,
  setTabHidden,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";

/**
 * Minimal repro of the frozen phone tiles (stability matrix, release build):
 * three phone tabs, faults injected on the viewer's view frames, and one
 * question per cycle: once the fault ends, how long until every sender sends
 * video to the viewer again and the viewer decodes it? Seconds, not minutes.
 *
 *   WGW_MEET_HINT_FAULTS=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-view-hint-faults.spec.ts
 *
 * Serve a production build against an API with APP_ENV=production (frames
 * and relay tree off: the plain RTP mesh, where a paused link is
 * `encodings[0].active = false`).
 *
 * Faults (`WGW_MEET_HINT_FAULTS_FAULT`):
 * - `lost-shown`: the viewer hides (every sender pauses), then its "shown"
 *   frames are dropped on the wire while it comes back. Before the fix the
 *   senders stay paused until the next change of view.
 * - `early-drop`: every view frame of the viewer is dropped for the first
 *   `_DROP_S` seconds after the page opens: the join, the channel opening and
 *   the first views all happen inside the fault.
 *
 * Options: _CYCLES (5), _DROP_S (12), _HEAL_LIMIT_S (30), _OUT (JSON).
 */

const RUN = process.env.WGW_MEET_HINT_FAULTS === "1";
const env = (key: string, fallback: string) =>
  process.env[`WGW_MEET_HINT_FAULTS_${key}`] ?? fallback;
const FAULT = env("FAULT", "lost-shown");
const CYCLES = Number(env("CYCLES", "5"));
const DROP_S = Number(env("DROP_S", "12"));
const HEAL_LIMIT_MS = Number(env("HEAL_LIMIT_S", "30")) * 1000;
const OUT = env("OUT", path.join("test-results", "meet-view-hint-faults.json"));
const PHONE = { width: 390, height: 664 };

test.skip(!RUN, "manual repro: set WGW_MEET_HINT_FAULTS=1");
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

/** In the viewer's page: drop outgoing view frames while `__wgwDropViews` is set. */
function viewFrameDropper(dropMs: number): void {
  const w = window as unknown as { __wgwDropViews?: boolean; __wgwDroppedViews?: number };
  w.__wgwDroppedViews = 0;
  if (dropMs > 0) {
    w.__wgwDropViews = true;
    setTimeout(() => {
      w.__wgwDropViews = false;
    }, dropMs);
  }
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: never) {
    // The mesh sends frames as bytes (JSON header plus optional payload).
    const value = data as unknown;
    let text = "";
    if (typeof value === "string") text = value;
    else if (value instanceof ArrayBuffer) text = new TextDecoder().decode(value);
    else if (ArrayBuffer.isView(value)) text = new TextDecoder().decode(value as ArrayBufferView);
    if (w.__wgwDropViews && text.includes('"t":"view"')) {
      w.__wgwDroppedViews = (w.__wgwDroppedViews ?? 0) + 1;
      return;
    }
    return send.call(this, data);
  };
}

async function setDrop(page: Page, on: boolean): Promise<void> {
  await page.evaluate((value) => {
    (window as unknown as { __wgwDropViews?: boolean }).__wgwDropViews = value;
  }, on);
}

async function micOff(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: "Disable audio" })
    .first()
    .evaluate((node) => (node as HTMLButtonElement).click());
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

/** Per sender: whether its encoding to the viewer is active, and the frames the viewer decoded from it. */
async function towardsViewer(viewer: CallTab, senders: readonly CallTab[]) {
  const viewerLinks = await linkStats(viewer.page);
  return Promise.all(
    senders.map(async (sender) => {
      const pair = linkBetween(await linkStats(sender.page), viewerLinks);
      return {
        sender: sender.user,
        active: pair ? pair.here.params?.active !== false : false,
        decoded: pair?.there.in?.framesDecoded ?? 0,
      };
    }),
  );
}

/** Milliseconds until every sender is active towards the viewer and the viewer decodes new frames. */
async function msUntilHealed(viewer: CallTab, senders: readonly CallTab[]): Promise<number> {
  const start = Date.now();
  let last = await towardsViewer(viewer, senders);
  while (Date.now() - start < HEAL_LIMIT_MS) {
    await viewer.page.waitForTimeout(250);
    const now = await towardsViewer(viewer, senders);
    const healed = now.every((link, i) => link.active && link.decoded > (last[i]?.decoded ?? 0));
    if (healed) return Date.now() - start;
    last = now;
  }
  return Number.POSITIVE_INFINITY;
}

test("view hints heal after injected faults (3 phone tabs)", async ({ browser }) => {
  test.setTimeout(15 * 60_000);
  const users = [OWNER, ...(await hintUsers(2))];
  const group = `e2e-hint-faults-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  const dropMs = FAULT === "early-drop" ? DROP_S * 1000 : 0;
  for (const [index, user] of users.entries()) {
    tabs.push(
      await openCallTab(browser, user, channelId, {
        viewport: PHONE,
        dpr: 2,
        beforeOpen: async (context) => {
          // Tab 0 is the viewer whose view frames the fault drops.
          if (index === 0) await context.addInitScript(viewFrameDropper, dropMs);
        },
      }),
    );
  }
  for (const [index, tab] of tabs.entries()) {
    await phoneCallButton(tab.page, index === 0 ? "Meet" : "Join");
  }
  for (const tab of tabs) await micOff(tab.page);
  const viewer = tabs[0] as CallTab;
  const senders = tabs.slice(1);
  const cycles: Array<{ cycle: number; healMs: number; pausedBefore: boolean[] }> = [];
  try {
    if (FAULT === "early-drop") {
      // Heal time counts from the end of the drop window.
      const sinceOpen = Date.now();
      await viewer.page.waitForFunction(
        () => !(window as unknown as { __wgwDropViews?: boolean }).__wgwDropViews,
        null,
        { timeout: dropMs + 60_000 },
      );
      const healMs = await msUntilHealed(viewer, senders);
      cycles.push({ cycle: 0, healMs, pausedBefore: [] });
      console.log(
        `early-drop: healed ${healMs} ms after the window (open + ${Date.now() - sinceOpen} ms)`,
      );
    } else {
      // Settle: everyone decodes everyone.
      expect(await msUntilHealed(viewer, senders)).toBeLessThan(HEAL_LIMIT_MS);
      for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
        await setTabHidden(viewer, true);
        // The "not shown" waits out its hold before it goes out.
        await viewer.page.waitForTimeout(4_000);
        const pausedBefore = (await towardsViewer(viewer, senders)).map((link) => !link.active);
        await setDrop(viewer.page, true);
        await setTabHidden(viewer, false);
        await viewer.page.waitForTimeout(1_000);
        await setDrop(viewer.page, false);
        const healMs = await msUntilHealed(viewer, senders);
        cycles.push({ cycle, healMs, pausedBefore });
        console.log(
          `lost-shown cycle ${cycle}: paused ${pausedBefore.join("/")} healed ${healMs} ms`,
        );
        await viewer.page.waitForTimeout(3_000);
      }
    }
  } finally {
    const dropped = await viewer.page
      .evaluate(() => (window as unknown as { __wgwDroppedViews?: number }).__wgwDroppedViews ?? 0)
      .catch(() => -1);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(
      OUT,
      JSON.stringify(
        { fault: FAULT, dropMs, dropped, healLimitMs: HEAL_LIMIT_MS, cycles },
        null,
        2,
      ),
    );
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
  const worst = Math.max(...cycles.map((c) => c.healMs));
  console.log(`worst heal ${worst} ms over ${cycles.length} cycle(s)`);
});
