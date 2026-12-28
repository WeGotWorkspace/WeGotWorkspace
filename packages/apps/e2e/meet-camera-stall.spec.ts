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
  clickCallButton,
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
import {
  framesState,
  freezeReport,
  pageNow,
  smallTreeInit,
  startFreezeWatch,
} from "./helpers/meet-video-frames";

/**
 * A camera that stops mid-call while it sends frames (#2959), on one Mac.
 *
 * On iPhone Safari the camera track stays `live`, not muted and enabled, but
 * gives no frames. Here the speaker's camera is a canvas (an init script
 * wraps `getUserMedia`): `__stallCamera()` stops drawing it, which is the same
 * to the page. Each later `getUserMedia` gets a fresh, moving canvas, as a
 * reopened camera would.
 *
 * Before: the frames watchdog ended frames for the call and RTP went on with
 * the frozen track: viewers kept a frozen picture. Now: the watchdog sees that
 * no camera frames reach the encoder, the session opens the camera again,
 * frames come back on the new track, and every viewer sees moving video.
 *
 *   WGW_MEET_CAMERA_STALL=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-camera-stall.spec.ts
 *
 * Serve a production build that keeps the dev hooks (`define:
 * { "import.meta.env.DEV": "true" }`). The stats beacon runs in memory on
 * every tab; `WGW_MEET_CAMERA_STALL_OUT` names the JSON result (with the
 * speaker's beacon summaries).
 */

const RUN = process.env.WGW_MEET_CAMERA_STALL === "1";
const OUT =
  process.env.WGW_MEET_CAMERA_STALL_OUT ?? path.join("test-results", "meet-camera-stall.json");
const SPEAKER = "Hint 1";
const VIEWERS = 6;
const VIEWPORT = { width: 1280, height: 800 };

test.skip(!RUN, "manual e2e: set WGW_MEET_CAMERA_STALL=1");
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

/** Before the page opens: the dev stats beacon keeps its summaries in memory. */
async function beaconInit(context: CallTab["context"]): Promise<void> {
  await context.addInitScript(() => localStorage.setItem("wgw.dev.meetStatsBeacon", "memory"));
}

/** Before the page opens: the camera is a moving canvas; `__stallCamera()` freezes the latest one. */
async function canvasCameraInit(context: CallTab["context"]): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as {
      __camOpens: number;
      __stallCamera: () => void;
    };
    w.__camOpens = 0;
    const stops: Array<() => void> = [];
    w.__stallCamera = () => stops.at(-1)?.();
    const devices = navigator.mediaDevices;
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      const stream = constraints?.audio
        ? await original({ audio: constraints.audio, video: false })
        : new MediaStream();
      if (!constraints?.video) return stream;
      w.__camOpens += 1;
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const draw = canvas.getContext("2d") as CanvasRenderingContext2D;
      const hue = (w.__camOpens * 120) % 360;
      // Frames only when asked for: a frozen canvas sends nothing, like a stalled camera.
      const [track] = canvas.captureStream(0).getVideoTracks() as CanvasCaptureMediaStreamTrack[];
      let frame = 0;
      const timer = window.setInterval(() => {
        frame += 1;
        draw.fillStyle = `hsl(${(hue + frame) % 360} 60% 45%)`;
        draw.fillRect(0, 0, 640, 360);
        draw.fillStyle = "#fff";
        draw.font = "64px sans-serif";
        draw.fillText(`camera ${w.__camOpens} · ${frame}`, 20 + ((frame * 5) % 200), 200);
        track?.requestFrame();
      }, 33);
      stops.push(() => window.clearInterval(timer));
      if (track) stream.addTrack(track);
      return stream;
    };
  });
}

async function micOff(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Disable audio" }).click();
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

type Sending = {
  targets: string[];
  encoding: boolean;
  failed: string[];
  stall: { kind: string; framesIn: number | null; framesOut: number; action: string } | null;
} | null;

async function sending(page: Page): Promise<Sending> {
  return ((await framesState(page))?.sending ?? null) as Sending;
}

/** Video bytes the tab sent (RTP plus the data channels that carry frames), and when. */
async function videoSent(page: Page): Promise<{ at: number; bytes: number }> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    let bytes = 0;
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if ((r.type === "outbound-rtp" && r.kind === "video") || r.type === "data-channel") {
          bytes += Number(r.bytesSent ?? 0);
        }
      });
    }
    return { at: performance.now(), bytes };
  });
}

async function videoKbps(page: Page, ms: number): Promise<number> {
  const from = await videoSent(page);
  await page.waitForTimeout(ms);
  const to = await videoSent(page);
  return Math.round(((to.bytes - from.bytes) * 8) / (to.at - from.at));
}

test("a camera that stops while it sends frames is opened again and video comes back (#2959)", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  await setRelaySwitch(true);
  const users = [OWNER, ...(await hintUsers(VIEWERS))];
  const group = `e2e-camera-stall-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  const consoles: Record<string, string[]> = {};
  try {
    for (const [index, user] of users.entries()) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          beforeOpen: async (context) => {
            await relayTreeInit(true)(context);
            await smallTreeInit(2)(context);
            await beaconInit(context);
            if (index === 1) await canvasCameraInit(context);
          },
        }),
      );
      const tab = tabs.at(-1) as CallTab;
      tab.page.on("console", (message) => {
        const text = message.text();
        if (!/\[meet\] (frames|camera)/.test(text)) return;
        (consoles[tab.user] ??= []).push(`${Date.now() % 1_000_000} ${text.slice(0, 300)}`);
      });
    }
    const speaker = tabs[1] as CallTab;
    const viewers = tabs.filter((tab) => tab !== speaker);
    await startCall(tabs);
    for (const viewer of viewers) {
      await micOff(viewer.page);
      await cameraOff(viewer.page);
    }
    for (const viewer of viewers) {
      await expect
        .poll(() => tilePlays(viewer.page, SPEAKER, "any"), {
          timeout: 90_000,
          message: `${viewer.user} plays the speaker`,
        })
        .toBe(true);
      await pinTile(viewer.page, SPEAKER);
    }
    // The speaker sends frames to at least one relay.
    await expect
      .poll(async () => (await sending(speaker.page))?.targets.length ?? 0, {
        timeout: 60_000,
        message: "the speaker sends frames to a relay",
      })
      .toBeGreaterThan(0);
    const before = await videoKbps(speaker.page, 5000);

    // The camera stops: live, not muted, enabled, no frames.
    const stalledAt = Date.now();
    await speaker.page.evaluate(() =>
      (window as unknown as { __stallCamera: () => void }).__stallCamera(),
    );
    // The frames watchdog, or the RTP camera watch once the relays dropped
    // the silent tree, finds the stall and opens the camera again.
    await expect
      .poll(
        () => speaker.page.evaluate(() => (window as unknown as { __camOpens: number }).__camOpens),
        { timeout: 40_000, message: "the camera is opened again" },
      )
      .toBe(2);
    const foundAfterMs = Date.now() - stalledAt;
    const stall = (await sending(speaker.page))?.stall ?? null;
    const foundBy = (consoles[speaker.user] ?? []).filter((line) => /stalled/.test(line));
    await expect
      .poll(
        async () => {
          const now = await sending(speaker.page);
          return !!now && now.encoding && now.targets.length > 0 && now.failed.length === 0;
        },
        { timeout: 60_000, message: "frames come back on the new camera" },
      )
      .toBe(true);
    const backAfterMs = Date.now() - stalledAt;
    // Every viewer sees moving video again.
    for (const viewer of viewers) {
      await expect
        .poll(() => tilePlays(viewer.page, SPEAKER, "any"), {
          timeout: 60_000,
          message: `${viewer.user} plays the speaker again`,
        })
        .toBe(true);
    }
    for (const viewer of viewers) await startFreezeWatch(viewer.page, SPEAKER);
    const from = await Promise.all(viewers.map((viewer) => pageNow(viewer.page)));
    const after = await videoKbps(speaker.page, 15_000);
    const reports = await Promise.all(
      viewers.map((viewer, index) => freezeReport(viewer.page, from[index])),
    );
    const beacon = await speaker.page.evaluate(
      () => (window as unknown as { __wgwMeetStats?: unknown[] }).__wgwMeetStats ?? [],
    );
    const camOpens = await speaker.page.evaluate(
      () => (window as unknown as { __camOpens: number }).__camOpens,
    );
    const result = {
      camOpens,
      stall,
      foundAfterMs,
      foundBy,
      backAfterMs,
      speakerVideoKbps: { before, after },
      speakerFrames: await framesState(speaker.page),
      speakerPlan: (await treeState(speaker.page))?.planInput ?? null,
      viewerFps: reports.map((report) => Math.round(report.fps * 10) / 10),
      viewerFreezes: reports.map((report) => report.freezes),
      consoles,
      beacon,
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    test.info().annotations.push({
      type: "result",
      description: JSON.stringify({ ...result, beacon: beacon.length, speakerFrames: undefined }),
    });

    // One stall, one reopen: a camera that runs again is not opened a third time.
    expect(camOpens, "the camera was opened once more, not again and again").toBe(2);
    // When the frames watchdog found it, it saw no camera frames reach the encoder.
    if (stall) expect(stall.kind, "no camera frames reached the encoder").toBe("camera");
    expect(after, "the speaker sends real video again").toBeGreaterThan(200);
    for (const [index, report] of reports.entries()) {
      expect(report.fps, `${viewers[index]?.user} sees moving video`).toBeGreaterThan(10);
    }
    // The beacon tells the camera track's state: live, not muted, enabled.
    const last = beacon.at(-1) as
      { cam?: unknown[][]; tiles?: Array<{ n: string; fps: number }> } | undefined;
    expect(last?.cam?.find((row) => row[0] === "camera")?.slice(1, 4)).toEqual([
      "live",
      false,
      true,
    ]);
    // The speaker's own self-view plays the new camera.
    const self = last?.tiles?.find((tile) => tile.n === SPEAKER);
    expect(self?.fps ?? 0, "the self-view moves again").toBeGreaterThan(10);
  } catch (error) {
    // What the speaker's frames sender and beacon saw, to tell why it failed.
    const speaker = tabs[1];
    if (speaker) {
      const dump = {
        speakerFrames: await framesState(speaker.page).catch(() => null),
        camOpens: await speaker.page
          .evaluate(() => (window as unknown as { __camOpens?: number }).__camOpens ?? null)
          .catch(() => null),
        consoles,
        beacon: await speaker.page
          .evaluate(
            () => (window as unknown as { __wgwMeetStats?: unknown[] }).__wgwMeetStats ?? [],
          )
          .catch(() => []),
      };
      fs.writeFileSync(test.info().outputPath("failure.json"), JSON.stringify(dump, null, 2));
    }
    throw error;
  } finally {
    for (const tab of tabs) await clickCallButton(tab, "Leave").catch(() => {});
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});
