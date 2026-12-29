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
 * `WGW_SHARE_PAUSED_SHOTS=<dir>` saves the viewer, the late joiner and the sharer.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const SHARER = "Hint 2";
const PAUSED = `Screen sharing paused. ${SHARER} switched to another app.`;
const SHARER_NOTICE = "Screen sharing paused while you're in another app";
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
    await expect(A.getByText(PAUSED)).toHaveCount(0, { timeout: 10_000 });
    await expect(late.page.getByText(PAUSED)).toHaveCount(0, { timeout: 10_000 });
    await shot(A, "5-viewer-resumed");
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});
