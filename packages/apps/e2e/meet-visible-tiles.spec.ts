import { expect, test, type Page } from "./helpers/live-test";
import { api, OWNER } from "./helpers/live-matrix";
import {
  hintUsers,
  linkBetween,
  linkStats,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";

/**
 * Only the right tiles (#2465). A phone-width viewer in a call of seven shows
 * four remote videos and "+2 audio only". When a hidden person talks, they
 * get a tile within a second or so, and the person silent the longest goes
 * audio only, so that sender pauses its video to the viewer (#2464). Before
 * the seventh joins, nobody is hidden: never exactly one. Seven people need a
 * room cap above the default of 6, so the test raises it and puts it back.
 *
 * Each tab's microphone is a tone the test turns on and off, so the test, not
 * Chromium's periodic fake beep, decides who speaks.
 */

const PHONE = { width: 390, height: 844 };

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

async function talk(tab: CallTab, on: boolean): Promise<void> {
  await tab.page.evaluate((value) => {
    (window as unknown as { __talk?: (on: boolean) => void }).__talk?.(value);
  }, on);
}

/** Names on the video tiles of the call stage, self included. */
async function tileNames(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".meet-call-stage__body .meet-peer-tile__name")].map(
      (node) => node.textContent?.trim() ?? "",
    ),
  );
}

async function audioOnlyLabel(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.querySelector(".meet-call-stage__body .meet-audio-only__label")?.textContent ?? null,
  );
}

/** Narrow the viewer to a phone and close what covers the stage there. */
async function toPhone(page: Page): Promise<void> {
  await page.setViewportSize(PHONE);
  for (let i = 0; i < 3; i += 1) {
    const box = await page
      .getByRole("button", { name: "New meeting" })
      .first()
      .boundingBox()
      .catch(() => null);
    if (!box || box.x < 0) break;
    // The channel drawer opens over the stage; tap its scrim.
    await page.mouse.click(PHONE.width - 10, PHONE.height / 2);
    await page.waitForTimeout(800);
  }
  const closeChat = page.getByRole("button", { name: "Close chat" }).filter({ visible: true });
  if (await closeChat.count()) await closeChat.first().click();
  await expect(page.locator(".meet-call-stage__body")).toHaveAttribute("data-device", "phone");
}

async function setRoomCap(value: string): Promise<void> {
  const res = await api(OWNER, "PUT", "/admin/settings", { values: { meet_max_peers: value } });
  if (res.status >= 300) throw new Error(`room cap ${res.status} ${JSON.stringify(res.json)}`);
}

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a phone never hides just one, shows four of seven, and lets a speaker in", async ({
  browser,
}) => {
  test.setTimeout(360_000);
  const hints = await hintUsers(6);
  const channelId = await teamChannel(`e2e-tiles-${Date.now().toString(36)}`, [OWNER, ...hints]);
  const tabs: CallTab[] = [];
  // Pin the room cap so seven people fit whatever the default is (an admin setting, 2 to 15).
  await setRoomCap("8");
  try {
    for (const user of [OWNER, ...hints]) {
      const tab = await openCallTab(browser, user, channelId);
      await tab.context.addInitScript(toneMicrophone);
      await tab.page.reload();
      tabs.push(tab);
    }
    const [viewer, ...others] = tabs as [CallTab, ...CallTab[]];
    const latecomer = others.at(-1)!;
    const name = (tab: CallTab) => `Hint ${hints.indexOf(tab.user) + 1}`;
    const connected = async () =>
      (await linkStats(viewer.page)).filter((link) => link.state === "connected").length;

    // Six people: hiding would leave exactly one out, so everyone gets video.
    await startCall(tabs.slice(0, -1));
    await toPhone(viewer.page);
    await expect.poll(connected, { timeout: 90_000 }).toBe(others.length - 1);
    await expect.poll(() => tileNames(viewer.page), { timeout: 60_000 }).toHaveLength(6);
    expect(await audioOnlyLabel(viewer.page)).toBeNull();

    // The seventh joins (from a fresh load, so the page knows the call is live).
    await latecomer.page.reload();
    await latecomer.page
      .getByRole("button", { name: "Join", exact: true })
      .first()
      .click({ timeout: 30_000 });
    await latecomer.page.getByRole("button", { name: "Leave" }).first().waitFor();
    await expect.poll(connected, { timeout: 90_000 }).toBe(others.length);

    // Seven people: self plus four videos, and two on audio only.
    await expect.poll(() => tileNames(viewer.page), { timeout: 60_000 }).toHaveLength(5);
    await expect.poll(() => audioOnlyLabel(viewer.page)).toBe("+2 audio only");
    const shown = await tileNames(viewer.page);
    const hidden = others.filter((tab) => !shown.includes(name(tab)));
    expect(hidden).toHaveLength(2);
    const speaker = hidden[0]!;

    const sendsTo = async (from: CallTab) =>
      linkBetween(await linkStats(from.page), await linkStats(viewer.page))?.here.params?.active;
    // Not shown means audio only: the hidden speaker's sender paused that video.
    await expect.poll(() => sendsTo(speaker), { timeout: 15_000 }).toBe(false);

    // The hidden person talks: they get a tile, and their video to the viewer resumes.
    await talk(speaker, true);
    await expect.poll(() => tileNames(viewer.page), { timeout: 10_000 }).toContain(name(speaker));
    expect(await tileNames(viewer.page)).toHaveLength(5);
    expect(await audioOnlyLabel(viewer.page)).toBe("+2 audio only");
    await expect.poll(() => sendsTo(speaker), { timeout: 10_000 }).not.toBe(false);
    const nowShown = await tileNames(viewer.page);
    const goneAudioOnly = others.filter(
      (tab) => shown.includes(name(tab)) && !nowShown.includes(name(tab)),
    );
    expect(goneAudioOnly, "one shown person makes room").toHaveLength(1);
    // That person's sender pauses its video to the viewer after the 2 s hold.
    await expect.poll(() => sendsTo(goneAudioOnly[0]!), { timeout: 15_000 }).toBe(false);
    test.info().annotations.push({
      type: "speaker change",
      description: JSON.stringify({ before: shown, after: nowShown }),
    });
    await talk(speaker, false);
  } finally {
    for (const tab of tabs) await tab.context.close();
    // Back to the instance default.
    await setRoomCap("");
  }
});
