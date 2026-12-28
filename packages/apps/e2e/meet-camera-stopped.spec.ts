import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { hintUsers, openCallTab, startCall, teamChannel } from "./helpers/meet-video-stats";
import { deleteTeam, tilePlays } from "./helpers/meet-relay-tree";

/**
 * Our camera stops mid-call and cannot be opened again (#2959): the sender
 * sees "Your camera stopped" with "Restart camera", everyone else the
 * camera-off avatar, and nothing (no black picture) goes out. The restart
 * opens the camera again and the viewers get video back.
 *
 * Hint 2's camera is a canvas (an init script wraps `getUserMedia`):
 * `__freezeCamera()` stops its frames, `__failCamera(true)` makes the next
 * camera open fail, as a camera another app holds does.
 *
 * `WGW_CAMERA_STOPPED_SHOTS=<dir>` saves both tabs live, stopped and restarted.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const SENDER = "Hint 2";
const SHOTS = process.env.WGW_CAMERA_STOPPED_SHOTS;

type CameraHooks = {
  __freezeCamera: () => void;
  __resumeCamera: () => void;
  __failCamera: (fail: boolean) => void;
};

/** Before the page opens: the camera is a moving canvas that can freeze, and opening it can fail. */
async function breakableCamera(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as CameraHooks;
    let drawing = true;
    let fail = false;
    w.__freezeCamera = () => {
      drawing = false;
    };
    w.__resumeCamera = () => {
      drawing = true;
    };
    w.__failCamera = (next) => {
      fail = next;
    };
    const devices = navigator.mediaDevices;
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      if (constraints?.video && fail) {
        throw new DOMException("Could not start video source", "NotReadableError");
      }
      const stream = constraints?.audio
        ? await original({ audio: constraints.audio, video: false })
        : new MediaStream();
      if (!constraints?.video) return stream;
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const draw = canvas.getContext("2d") as CanvasRenderingContext2D;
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

/** Video bytes this tab sent so far, over every connection. */
async function videoBytesSent(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    let bytes = 0;
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      const report = await pc.getStats();
      report.forEach((stat: Record<string, unknown>) => {
        if (stat.type === "outbound-rtp" && stat.kind === "video") {
          bytes += Number(stat.bytesSent ?? 0);
        }
      });
    }
    return bytes;
  });
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test("a camera that stops and cannot reopen shows a notice, and Restart camera brings it back", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const users = await hintUsers(2);
  const group = `e2e-camera-stopped-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  const tabs: Awaited<ReturnType<typeof openCallTab>>[] = [];
  try {
    const viewer = await openCallTab(browser, users[0] as string, channelId);
    tabs.push(viewer);
    const sender = await openCallTab(browser, users[1] as string, channelId, {
      beforeOpen: breakableCamera,
    });
    tabs.push(sender);
    await startCall([viewer, sender]);
    const A = viewer.page;
    const B = sender.page;

    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 60_000 }).toBe(true);
    await expect(B.getByText("Your camera stopped")).toHaveCount(0);
    await shot(A, "1-viewer-live");
    await shot(B, "1-sender-live");

    // The camera stops giving frames, and opening it again fails.
    await B.evaluate(() => {
      const w = window as unknown as CameraHooks;
      w.__failCamera(true);
      w.__freezeCamera();
    });
    await expect(B.getByText("Your camera stopped")).toBeVisible({ timeout: 30_000 });
    await expect(B.getByRole("button", { name: "Restart camera" })).toBeVisible();
    await expect.poll(() => avatarShown(A, SENDER), { timeout: 10_000 }).toBe(true);
    // Nothing goes out: no black picture.
    const before = await videoBytesSent(B);
    await B.waitForTimeout(3_000);
    const sentWhileStopped = (await videoBytesSent(B)) - before;
    console.log(`video bytes sent in 3 s while stopped: ${sentWhileStopped}`);
    expect(sentWhileStopped).toBeLessThan(2_000);
    await shot(A, "2-viewer-stopped");
    await shot(B, "2-sender-stopped");

    // The camera is free again: one tap restarts it.
    await B.evaluate(() => {
      const w = window as unknown as CameraHooks;
      w.__failCamera(false);
      w.__resumeCamera();
    });
    await B.getByRole("button", { name: "Restart camera" }).click();
    await expect(B.getByText("Your camera stopped")).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => avatarShown(A, SENDER), { timeout: 15_000 }).toBe(false);
    await expect.poll(() => tilePlays(A, SENDER, "any"), { timeout: 15_000 }).toBe(true);
    await shot(A, "3-viewer-restarted");
    await shot(B, "3-sender-restarted");
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});
