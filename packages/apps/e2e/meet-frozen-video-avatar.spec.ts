import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { hintUsers, openCallTab, startCall, teamChannel } from "./helpers/meet-video-stats";
import { deleteTeam, tilePlays } from "./helpers/meet-relay-tree";

/**
 * A peer whose video stops while the camera stays on (#3027): a locked phone
 * or an app in the background. The track stays live and sends nothing, so the
 * viewer held the last frame. Now the viewer shows the camera-off avatar after
 * about three seconds, and the video again as soon as frames come back.
 *
 * Hint 2's camera is a canvas that draws only while asked to (an init script
 * wraps `getUserMedia`): `__freezeCamera()` stops it, `__resumeCamera()` starts
 * it again. Resume comes well before the sender's own camera watch (#2959)
 * would reopen the camera.
 *
 * `WGW_FROZEN_VIDEO_SHOTS=<dir>` saves the viewer's tab live, frozen and back.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const SENDER = "Hint 2";
const SHOTS = process.env.WGW_FROZEN_VIDEO_SHOTS;

/** Before the page opens: the camera is a moving canvas that can freeze and resume. */
async function freezableCamera(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as { __freezeCamera: () => void; __resumeCamera: () => void };
    let drawing = true;
    w.__freezeCamera = () => {
      drawing = false;
    };
    w.__resumeCamera = () => {
      drawing = true;
    };
    const devices = navigator.mediaDevices;
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      const stream = constraints?.audio
        ? await original({ audio: constraints.audio, video: false })
        : new MediaStream();
      if (!constraints?.video) return stream;
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const draw = canvas.getContext("2d") as CanvasRenderingContext2D;
      // Frames only when asked for: a frozen canvas sends nothing, like a locked phone.
      const [track] = canvas.captureStream(0).getVideoTracks() as CanvasCaptureMediaStreamTrack[];
      let frame = 0;
      window.setInterval(() => {
        if (!drawing) return;
        frame += 1;
        draw.fillStyle = `hsl(${frame % 360} 60% 45%)`;
        draw.fillRect(0, 0, 640, 360);
        draw.fillStyle = "#fff";
        draw.font = "64px sans-serif";
        draw.fillText(`frame ${frame}`, 20 + ((frame * 5) % 200), 200);
        track?.requestFrame();
      }, 33);
      if (track) stream.addTrack(track);
      return stream;
    };
  });
}

/** The tile for `name` shows its avatar (the camera-off fill). */
async function avatarShown(page: Page, name: string): Promise<boolean> {
  return page.evaluate((who) => {
    const tile = [...document.querySelectorAll(".meet-peer-tile")].find(
      (node) => node.querySelector(".meet-peer-tile__name")?.textContent?.trim() === who,
    );
    return Boolean(tile?.querySelector(".meet-peer-tile__fill .user-avatar"));
  }, name);
}

/** Milliseconds until `check` holds, polled every 100 ms, or null after `timeout`. */
async function msUntil(page: Page, check: () => Promise<boolean>, timeout: number) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await check()) return Date.now() - started;
    await page.waitForTimeout(100);
  }
  return null;
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test("a peer whose frames stop shows the camera-off avatar, and video when they resume", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const users = await hintUsers(2);
  const group = `e2e-frozen-video-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: Awaited<ReturnType<typeof openCallTab>>[] = [];
  try {
    const viewer = await openCallTab(browser, users[0] as string, channelId);
    tabs.push(viewer);
    const sender = await openCallTab(browser, users[1] as string, channelId, {
      beforeOpen: freezableCamera,
    });
    tabs.push(sender);
    await startCall([viewer, sender]);
    const A = viewer.page;
    const B = sender.page;

    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 60_000 }).toBe(true);
    expect(await avatarShown(A, SENDER)).toBe(false);
    await shot(A, "1-live");

    // A brief hiccup (well under the threshold) does not flash the avatar.
    await B.evaluate(() => (window as unknown as { __freezeCamera: () => void }).__freezeCamera());
    const hiccup = await msUntil(A, () => avatarShown(A, SENDER), 1_500);
    await B.evaluate(() => (window as unknown as { __resumeCamera: () => void }).__resumeCamera());
    expect(hiccup, "no avatar on a 1.5 s hiccup").toBeNull();
    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 10_000 }).toBe(true);

    // The phone locks: no frames, the track stays live.
    await B.evaluate(() => (window as unknown as { __freezeCamera: () => void }).__freezeCamera());
    const toAvatar = await msUntil(A, () => avatarShown(A, SENDER), 8_000);
    console.log(`frozen video → avatar after ${toAvatar} ms`);
    expect(toAvatar, "the avatar shows").not.toBeNull();
    expect(toAvatar!).toBeGreaterThanOrEqual(2_500);
    expect(toAvatar!).toBeLessThan(5_000);
    await shot(A, "2-frozen-avatar");

    // Unlocked: frames again, the video comes back without a rejoin.
    await B.evaluate(() => (window as unknown as { __resumeCamera: () => void }).__resumeCamera());
    const toVideo = await msUntil(A, async () => !(await avatarShown(A, SENDER)), 5_000);
    console.log(`frames back → video after ${toVideo} ms`);
    expect(toVideo, "the video shows again").not.toBeNull();
    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 5_000 }).toBe(true);
    await shot(A, "3-video-back");
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});
