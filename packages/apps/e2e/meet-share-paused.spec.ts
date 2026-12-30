import { expect, test, type Page } from "./helpers/live-test";
import {
  clickCallButton,
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
} from "./helpers/meet-video-stats";
import { deleteTeam } from "./helpers/meet-relay-tree";
import { fakeScreen } from "./helpers/meet-share-probe";

/**
 * A phone sharer switches to another app (#2938): iPhone Safari stops the
 * share in the background. The sharer's page visibility goes out as a small
 * state with the media state, so viewers read "Screen sharing paused. Hint 2
 * switched to another app." on the share tile, and so does someone who joins
 * during the pause. When the sharer comes back it clears, and the sharer gets
 * a toast that says what happened.
 *
 * Hint 2 plays the phone: a canvas screen to share, `(pointer: coarse) and
 * (hover: none)` matches, and the test flips its page hidden and visible.
 *
 * A late joiner's link starts from the screen, not the camera (#3210): the
 * second test reads the picture off every inbound receiver during the pause,
 * and checks it is still the screen, on the same links, once the sharer is back.
 *
 * `WGW_SHARE_PAUSED_SHOTS=<dir>` saves the viewer, the late joiner and the sharer.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const SHARER = "Hint 2";
const PAUSED = `Screen sharing paused. ${SHARER} switched to another app.`;
const SHARER_NOTICE = "Screen sharing paused while you're in another app";
const SHARE_PAUSED_WHY =
  "Phones, iPhone in particular, stop or slow down screen sharing in the background. It continues when you come back to the call.";
const SHOTS = process.env.WGW_SHARE_PAUSED_SHOTS;

/** This page acts as a phone: a touch screen without hover. */
async function actAsPhone(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query === "(pointer: coarse) and (hover: none)"
        ? ({ matches: true, media: query } as MediaQueryList)
        : original(query);
  });
}

/** The page goes to the background (another app in front) or comes back. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (next ? "hidden" : "visible"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => next });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

type InboundPicture = { width: number; height: number; light: number };

/**
 * Every live inbound video on this tab, read straight from its receiver (the
 * tile hides the picture while the share is paused): its size and how light
 * its top edge is. The fake screen's top edge is near white; a camera is not.
 */
async function inboundPictures(page: Page): Promise<InboundPicture[]> {
  return page.evaluate(async () => {
    const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const tracks = pcs
      .filter((pc) => pc.connectionState !== "closed")
      .flatMap((pc) => pc.getReceivers().map((receiver) => receiver.track))
      .filter((track) => track.kind === "video" && track.readyState === "live");
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
    const pictures: InboundPicture[] = [];
    for (const track of tracks) {
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = new MediaStream([track]);
      void video.play().catch(() => {});
      const until = Date.now() + 3000;
      while (video.videoWidth === 0 && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (video.videoWidth === 0) continue;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, 2).data;
      let sum = 0;
      for (let at = 0; at < data.length; at += 4) {
        sum += ((data[at] ?? 0) + (data[at + 1] ?? 0) + (data[at + 2] ?? 0)) / 3;
      }
      pictures.push({
        width: video.videoWidth,
        height: video.videoHeight,
        light: Math.round(sum / (data.length / 4)),
      });
      video.srcObject = null;
    }
    return pictures;
  });
}

/** One inbound video on this tab is the fake screen: 16:9 with a near-white top edge. */
async function receivesScreen(page: Page): Promise<boolean> {
  const pictures = await inboundPictures(page);
  return pictures.some(
    (picture) => picture.light > 230 && Math.abs(picture.width / picture.height - 16 / 9) < 0.05,
  );
}

/** Peer connections this tab ever made: a reconnect adds one. */
async function peerConnectionCount(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs?.length ?? 0,
  );
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test("a phone share paused in the background says so to viewers and late joiners, and clears on return", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const users = await hintUsers(3);
  const group = `e2e-share-paused-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: Awaited<ReturnType<typeof openCallTab>>[] = [];
  try {
    const viewer = await openCallTab(browser, users[0] as string, channelId);
    tabs.push(viewer);
    const sharer = await openCallTab(browser, users[1] as string, channelId);
    tabs.push(sharer);
    await startCall([viewer, sharer]);
    const A = viewer.page;
    const B = sharer.page;

    await actAsPhone(B);
    await fakeScreen(B);
    await B.getByRole("button", { name: "Share screen" }).click();
    await expect(B.getByRole("button", { name: "Stop sharing" })).toBeVisible();
    await expect(A.getByText("Presenting").first()).toBeAttached({ timeout: 30_000 });
    await expect(A.getByText(PAUSED)).toHaveCount(0);
    await shot(A, "1-viewer-sharing");

    // The sharer switches to another app.
    await setHidden(B, true);
    await expect(A.getByText(PAUSED).first()).toBeVisible({ timeout: 10_000 });
    await shot(A, "2-viewer-paused");

    // Someone joins while the share is paused: the same text.
    const late = await openCallTab(browser, users[2] as string, channelId);
    tabs.push(late);
    await clickCallButton(late, "Join");
    await expect(late.page.getByText(PAUSED).first()).toBeVisible({ timeout: 45_000 });
    await shot(late.page, "3-late-joiner-paused");

    // The sharer comes back: it clears for everyone, and the sharer is told.
    await setHidden(B, false);
    await expect(B.getByText(SHARER_NOTICE)).toBeVisible({ timeout: 10_000 });
    // The toasts paused while hidden; let the shorter "joined the call" go, so the shot shows ours.
    await expect(B.getByText(/joined the call/)).toHaveCount(0, { timeout: 10_000 });
    await expect(B.getByText(SHARER_NOTICE)).toBeVisible();
    await shot(B, "4-sharer-back");
    // The same notice, with why a phone pauses (#3210), in the dark theme.
    await expect(B.getByText(SHARE_PAUSED_WHY)).toBeVisible();
    if (SHOTS) {
      await B.emulateMedia({ colorScheme: "dark" });
      // Let the theme's colour transitions finish before the picture.
      await B.waitForTimeout(800);
      await shot(B, "4-sharer-back-dark");
      await B.emulateMedia({ colorScheme: null });
    }
    await expect(A.getByText(PAUSED)).toHaveCount(0, { timeout: 10_000 });
    await expect(late.page.getByText(PAUSED)).toHaveCount(0, { timeout: 10_000 });
    await shot(A, "5-viewer-resumed");
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});

test("someone who joins during a paused phone share gets the screen, and sees it live when the sharer is back (#3210)", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const users = await hintUsers(3);
  const group = `e2e-share-paused-late-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: Awaited<ReturnType<typeof openCallTab>>[] = [];
  try {
    const viewer = await openCallTab(browser, users[0] as string, channelId);
    tabs.push(viewer);
    const sharer = await openCallTab(browser, users[1] as string, channelId);
    tabs.push(sharer);
    await startCall([viewer, sharer]);
    const B = sharer.page;

    // The sharer's camera is on, so a new link could start from it.
    await expect(viewer.page.getByText(SHARER).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => inboundPictures(viewer.page), { timeout: 30_000 }).not.toEqual([]);
    await actAsPhone(B);
    await fakeScreen(B);
    await B.getByRole("button", { name: "Share screen" }).click();
    await expect(B.getByRole("button", { name: "Stop sharing" })).toBeVisible();
    await expect.poll(() => receivesScreen(viewer.page), { timeout: 30_000 }).toBe(true);

    // The sharer switches to another app; then someone joins.
    await setHidden(B, true);
    await expect(viewer.page.getByText(PAUSED).first()).toBeVisible({ timeout: 10_000 });
    const late = await openCallTab(browser, users[2] as string, channelId);
    tabs.push(late);
    await clickCallButton(late, "Join");
    await expect(late.page.getByText(PAUSED).first()).toBeVisible({ timeout: 45_000 });
    // The new link carries the screen from the start, not the camera.
    await expect.poll(() => receivesScreen(late.page), { timeout: 30_000 }).toBe(true);
    const links = await peerConnectionCount(late.page);

    // The sharer comes back: the late joiner sees the live screen on the tile, on the same links.
    await setHidden(B, false);
    await expect(late.page.getByText(PAUSED)).toHaveCount(0, { timeout: 10_000 });
    await expect(
      late.page.locator(".meet-peer-tile", { hasText: SHARER }).locator("video").first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => receivesScreen(late.page), { timeout: 10_000 }).toBe(true);
    expect(await peerConnectionCount(late.page)).toBe(links);
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});
