import { expect, test, type Page } from "./helpers/live-test";
import { api, OWNER } from "./helpers/live-matrix";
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
 * The scrolling call grid on a phone (one list, a tile per person). Ten
 * people. A tile beyond the row below the screen is out of view, so its
 * sender pauses video to the viewer (#2464); scrolled into view it decodes
 * again, and the tiles scrolled away pause after the down-hold. Someone off
 * screen who talks moves into the first rows and decodes. After the tab was
 * hidden and shown again, every tile in view decodes within a few seconds
 * (the view heartbeat and the stale-hint path).
 *
 * Each tab's microphone is a tone the test turns on and off, so the test, not
 * Chromium's periodic fake beep, decides who speaks.
 */

const PHONE = { width: 390, height: 844 };
/** The other nine: phone-sized too, so the machine keeps up. */
const OTHER = { width: 390, height: 700 };
/** Frames in `WINDOW_MS` that count as a tile decoding, and as one that does not. */
const WINDOW_MS = 2_500;
const DECODING = 10;
const PAUSED = 5;

function toneMicrophone(): void {
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const gains: GainNode[] = [];
  (window as unknown as { __talk: (on: boolean) => void }).__talk = (on) => {
    for (const gain of gains) gain.gain.value = on ? 0.6 : 0;
  };
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    const stream = await original(constraints);
    if (!constraints?.audio) return stream;
    const context = new AudioContext();
    void context.resume();
    const tone = context.createOscillator();
    tone.frequency.value = 220;
    const gain = context.createGain();
    gain.gain.value = 0;
    const out = context.createMediaStreamDestination();
    tone.connect(gain).connect(out);
    tone.start();
    gains.push(gain);
    for (const track of stream.getAudioTracks()) {
      stream.removeTrack(track);
      track.stop();
    }
    for (const track of out.stream.getAudioTracks()) stream.addTrack(track);
    return stream;
  };
}

/**
 * Four cores on every tab: below the relay tree's eight (#2562), so no tab
 * offers to relay and each sender feeds the viewer directly. The direct link
 * then shows what the view report does.
 */
function fourCores(): void {
  Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => 4 });
}

async function talk(tab: CallTab, on: boolean): Promise<void> {
  await tab.page.evaluate((value) => {
    (window as unknown as { __talk?: (on: boolean) => void }).__talk?.(value);
  }, on);
}

/** Where each named tile sits: in view (at least half on screen), away (beyond the row below), or between. */
type Place = "in" | "near" | "away";

async function places(page: Page): Promise<Record<string, Place>> {
  return page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>(".meet-call-scroll-grid");
    if (!grid) return {};
    const box = grid.getBoundingClientRect();
    const items = [...grid.querySelectorAll<HTMLElement>(":scope > li")];
    const rowPx = items[0]?.getBoundingClientRect().height ?? 0;
    const out: Record<string, "in" | "near" | "away"> = {};
    for (const item of items) {
      const name = item.querySelector(".meet-peer-tile__name")?.textContent?.trim();
      if (!name) continue;
      const tile = item.getBoundingClientRect();
      const visible = Math.max(0, Math.min(tile.bottom, box.bottom) - Math.max(tile.top, box.top));
      if (visible >= tile.height / 2) out[name] = "in";
      // Beyond the prefetch row (one row past either edge) with some slack.
      else if (tile.top >= box.bottom + rowPx * 1.1 || tile.bottom <= box.top - rowPx * 1.1)
        out[name] = "away";
      else out[name] = "near";
    }
    return out;
  });
}

async function scrollGrid(page: Page, to: "top" | "bottom"): Promise<void> {
  await page.evaluate((where) => {
    const grid = document.querySelector<HTMLElement>(".meet-call-scroll-grid");
    if (grid) grid.scrollTop = where === "top" ? 0 : grid.scrollHeight;
  }, to);
}

async function setRoomCap(value: string): Promise<void> {
  // Ten people must fit whatever the instance default is. Builds where the cap
  // is fixed (no admin setting) refuse the write: then the fixed cap applies.
  await api(OWNER, "PUT", "/admin/settings", { values: { meet_max_peers: value } }).catch(
    () => undefined,
  );
}

test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
});

test("phone call grid: away tiles pause, scrolled-in tiles decode, a speaker comes to you, a hidden tab heals", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const hints = await hintUsers(9);
  const team = `e2e-scroll-grid-${Date.now().toString(36)}`;
  const channelId = await teamChannel(team, [OWNER, ...hints]);
  const tabs: CallTab[] = [];
  await setRoomCap("12");
  try {
    for (const [index, user] of [OWNER, ...hints].entries()) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: index === 0 ? PHONE : OTHER,
          dpr: 2,
          beforeOpen: async (context) => {
            await context.addInitScript(toneMicrophone);
            await context.addInitScript(fourCores);
          },
        }),
      );
    }
    // On a phone the channel list can cover the call buttons: click them directly.
    for (const [index, tab] of tabs.entries()) {
      await phoneCallButton(tab.page, index === 0 ? "Meet" : "Join");
    }
    const [viewer, ...others] = tabs as [CallTab, ...CallTab[]];
    const name = (tab: CallTab) => `Hint ${hints.indexOf(tab.user) + 1}`;
    const byName = (who: string) => others.find((tab) => name(tab) === who);
    await expect
      .poll(
        async () =>
          (await linkStats(viewer.page)).filter((link) => link.state === "connected").length,
        { timeout: 120_000, message: "the viewer is connected to everyone" },
      )
      .toBe(others.length);
    await expect
      .poll(async () => Object.keys(await places(viewer.page)).length, { timeout: 60_000 })
      .toBe(others.length + 1);

    /** Frames the viewer decoded from each sender over `WINDOW_MS`. */
    const decoded = async (): Promise<Record<string, number>> => {
      const frames = async () => {
        const mine = await linkStats(viewer.page);
        const out: Record<string, number> = {};
        for (const tab of others) {
          const pair = linkBetween(await linkStats(tab.page), mine);
          out[name(tab)] = pair?.there.in?.framesDecoded ?? 0;
        }
        return out;
      };
      const before = await frames();
      await viewer.page.waitForTimeout(WINDOW_MS);
      const after = await frames();
      return Object.fromEntries(
        Object.entries(after).map(([who, n]) => [who, n - (before[who] ?? 0)]),
      );
    };
    const sending = async (who: string) => {
      const tab = byName(who);
      if (!tab) return null;
      return linkBetween(await linkStats(tab.page), await linkStats(viewer.page))?.here.params
        ?.active;
    };
    const shot = async (label: string) =>
      test.info().attach(label, { body: await viewer.page.screenshot(), contentType: "image/png" });
    const log: Record<string, unknown> = {};

    // 1. The grid settles: tiles in view decode, tiles beyond the row below get nothing.
    await viewer.page.waitForTimeout(15_000);
    const top = await places(viewer.page);
    const inView = Object.keys(top).filter((who) => top[who] === "in" && byName(who));
    const away = Object.keys(top).filter((who) => top[who] === "away" && byName(who));
    log.top = top;
    expect(inView.length, "some remote tiles are in view").toBeGreaterThan(0);
    expect(away.length, "ten people on a phone leave some tiles away").toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const now = await decoded();
          return away.filter((who) => (now[who] ?? 0) >= PAUSED);
        },
        { timeout: 15_000, message: "away tiles decode nothing" },
      )
      .toEqual([]);
    for (const who of away) {
      expect(await sending(who), `${who} (away) pauses video to the viewer`).not.toBe(true);
    }
    const settled = await decoded();
    log.settled = settled;
    for (const who of inView) {
      expect(settled[who] ?? 0, `${who} (in view) decodes`).toBeGreaterThanOrEqual(DECODING);
    }
    await shot("phone-grid-top");

    // 2. Scroll to the end: the tiles now in view decode, those scrolled away pause.
    const scrolledAt = Date.now();
    await scrollGrid(viewer.page, "bottom");
    await viewer.page.waitForTimeout(500);
    const bottom = await places(viewer.page);
    log.bottom = bottom;
    const cameIn = Object.keys(bottom).filter((who) => bottom[who] === "in" && byName(who));
    const wentAway = Object.keys(bottom).filter((who) => bottom[who] === "away" && byName(who));
    expect(
      cameIn.some((who) => away.includes(who)),
      "scrolling brings away tiles into view",
    ).toBe(true);
    await expect
      .poll(
        async () => {
          const now = await decoded();
          return cameIn.filter((who) => (now[who] ?? 0) < DECODING);
        },
        { timeout: 10_000, message: "scrolled-in tiles decode" },
      )
      .toEqual([]);
    log.scrollInMs = Date.now() - scrolledAt;
    await expect
      .poll(
        async () => {
          const now = await decoded();
          return wentAway.filter((who) => (now[who] ?? 0) >= PAUSED);
        },
        { timeout: 15_000, message: "tiles scrolled away pause after the hold" },
      )
      .toEqual([]);
    await shot("phone-grid-bottom");

    // 3. Back to the top; someone away talks and moves into the first rows.
    await scrollGrid(viewer.page, "top");
    await viewer.page.waitForTimeout(4_000);
    const again = await places(viewer.page);
    const quiet = Object.keys(again).find((who) => again[who] === "away" && byName(who));
    expect(quiet, "a tile is away again at the top").toBeTruthy();
    const speaker = byName(quiet!)!;
    await talk(speaker, true);
    await expect
      .poll(async () => (await places(viewer.page))[quiet!], {
        timeout: 15_000,
        message: "the speaker's tile comes into view",
      })
      .toBe("in");
    await expect
      .poll(async () => (await decoded())[quiet!] ?? 0, {
        timeout: 10_000,
        message: "the speaker decodes at the viewer",
      })
      .toBeGreaterThanOrEqual(DECODING);
    await shot("phone-grid-speaker");
    await talk(speaker, false);

    // 4. Hide the tab and show it again: every tile in view decodes within the limit.
    await setTabHidden(viewer, true);
    await viewer.page.waitForTimeout(5_000);
    await setTabHidden(viewer, false);
    const shownAt = Date.now();
    const visible = await places(viewer.page);
    const showing = Object.keys(visible).filter((who) => visible[who] === "in" && byName(who));
    await expect
      .poll(
        async () => {
          const now = await decoded();
          return showing.filter((who) => (now[who] ?? 0) < DECODING);
        },
        { timeout: 10_000, message: "every tile in view decodes after the tab is shown" },
      )
      .toEqual([]);
    log.healAfterShownMs = Date.now() - shownAt;
    test.info().annotations.push({ type: "scroll grid", description: JSON.stringify(log) });
  } finally {
    for (const tab of tabs) {
      await tab.page
        .getByRole("button", { name: "Leave" })
        .first()
        .click({ timeout: 3_000 })
        .catch(() => undefined);
    }
    for (const tab of tabs) await tab.context.close();
    await setRoomCap("");
    await deleteTeam(team);
  }
});
