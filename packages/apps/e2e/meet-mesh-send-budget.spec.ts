import fs from "node:fs";
import path from "node:path";
import { test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  clickCallButton,
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import { cameraOff, deleteTeam, pinTile, setRelaySwitch } from "./helpers/meet-relay-tree";

/**
 * The plain mesh's send budget on a shaped uplink, on one Mac: one camera
 * (Hint 1) and eight viewers, no relay tree (as in release builds). Every tab
 * reaches the others only through a local TURN server; the sender's TURN
 * connections pass a shaper that holds all of its upload together to
 * `WGW_MEET_MESH_BUDGET_UPLINK_BPS` (default 2 Mbps), like a 4G uplink. Two
 * viewers pin the sender, the other six see it in the grid.
 *
 * Measured over a window after the pins settle: the sender's total upload,
 * its audio to every viewer (packets each sample: continuous), and the
 * height and frame rate each viewer receives.
 *
 * Set up first (`WGW_MEET_MESH_BUDGET_TURN_PORT`, default 3480, and
 * `WGW_MEET_MESH_BUDGET_SHAPED_PORT`, default 3481):
 *
 *   docker run -d --name <name> -p 3480:3480/tcp coturn/coturn -n --listening-port=3480 \
 *     --lt-cred-mech --user=u:p --realm=e2e --no-tls --fingerprint
 *   node e2e/tools/uplink-shaper.mjs 3481 3480 2000000
 *
 * Then, against a build of the app (`WGW_APPS_E2E_BASE_URL`):
 *
 *   WGW_MEET_MESH_BUDGET=1 pnpm --filter @wgw/apps exec playwright test \
 *     --config playwright.live.config.mjs e2e/meet-mesh-send-budget.spec.ts
 *
 * `WGW_MEET_MESH_BUDGET_SETTLE_S` (default 30) and `_WINDOW_S` (default 40)
 * set the waits, `_OUT` the JSON result.
 */

const RUN = process.env.WGW_MEET_MESH_BUDGET === "1";
const UPLINK_BPS = Number(process.env.WGW_MEET_MESH_BUDGET_UPLINK_BPS ?? 2_000_000);
const TURN_PORT = Number(process.env.WGW_MEET_MESH_BUDGET_TURN_PORT ?? 3480);
const SHAPED_PORT = Number(process.env.WGW_MEET_MESH_BUDGET_SHAPED_PORT ?? 3481);
const SETTLE_MS = Number(process.env.WGW_MEET_MESH_BUDGET_SETTLE_S ?? 30) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MESH_BUDGET_WINDOW_S ?? 40) * 1000;
const OUT =
  process.env.WGW_MEET_MESH_BUDGET_OUT ?? path.join("test-results", "meet-mesh-send-budget.json");
const SENDER = "Hint 1";
const VIEWERS = 8;
const PINNED = 2;
const SAMPLE_MS = 2000;
const VIEWPORT = { width: 1280, height: 800 };

test.skip(!RUN, "manual e2e: set WGW_MEET_MESH_BUDGET=1");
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

/** Before the page opens: every connection of this tab through the TURN server on `port`. */
async function viaTurn(context: CallTab["context"], port: number): Promise<void> {
  await context.addInitScript((turnPort) => {
    const Original = window.RTCPeerConnection;
    class Relayed extends Original {
      constructor(config?: RTCConfiguration) {
        super({
          ...config,
          iceServers: [
            { urls: `turn:127.0.0.1:${turnPort}?transport=tcp`, username: "u", credential: "p" },
          ],
          iceTransportPolicy: "relay",
        });
      }
    }
    window.RTCPeerConnection = Relayed;
  }, port);
}

async function micOff(page: Page): Promise<void> {
  const disable = page.getByRole("button", { name: "Disable audio" });
  if ((await disable.count()) === 0) return;
  await disable.first().click();
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

/** What the sender's tab sent so far over every connection (transport and audio RTP). */
async function senderBytes(page: Page): Promise<{ at: number; total: number; audio: number }> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const out = { at: performance.now(), total: 0, audio: 0 };
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type === "transport") out.total += Number(r.bytesSent ?? 0);
        if (r.type === "outbound-rtp" && r.kind === "audio") out.audio += Number(r.bytesSent ?? 0);
      });
    }
    return out;
  });
}

/** What a viewer receives (only the sender sends): audio packets, video height and frame rate. */
async function viewerReceives(
  page: Page,
): Promise<{ audioPackets: number; height: number; fps: number }> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const out = { audioPackets: 0, height: 0, fps: 0 };
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type !== "inbound-rtp") return;
        if (r.kind === "audio") out.audioPackets += Number(r.packetsReceived ?? 0);
        if (r.kind === "video") {
          out.height = Math.max(out.height, Number(r.frameHeight ?? 0));
          out.fps = Math.max(out.fps, Math.round(Number(r.framesPerSecond ?? 0)));
        }
      });
    }
    return out;
  });
}

test("the plain mesh holds a sender to its shaped uplink: audio on, pinned views first", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  await setRelaySwitch(false);
  const hints = await hintUsers(VIEWERS);
  const users = [OWNER, ...hints];
  const group = `e2e-mesh-budget-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  for (const [index, user] of users.entries()) {
    tabs.push(
      await openCallTab(browser, user, channelId, {
        viewport: VIEWPORT,
        beforeOpen: (context) => viaTurn(context, index === 1 ? SHAPED_PORT : TURN_PORT),
      }),
    );
  }
  const sender = tabs[1] as CallTab;
  const viewers = tabs.filter((tab) => tab !== sender);
  await startCall(tabs);
  // A tab that dropped out of the call joins again.
  for (const tab of tabs) {
    if ((await tab.page.getByRole("button", { name: "Leave" }).count()) > 0) continue;
    await clickCallButton(tab, "Join");
    await tab.page.getByRole("button", { name: "Leave" }).first().waitFor({ timeout: 30_000 });
  }
  for (const viewer of viewers) {
    await micOff(viewer.page);
    if ((await viewer.page.getByRole("button", { name: "Disable video" }).count()) > 0) {
      await cameraOff(viewer.page);
    }
  }
  const pinned = viewers.slice(0, PINNED);
  for (const viewer of pinned) await pinTile(viewer.page, SENDER);
  await sender.page.waitForTimeout(SETTLE_MS);

  const samples: Array<{
    totalBps: number;
    audioBps: number;
    budget: unknown;
    viewers: Array<{
      user: string;
      pinned: boolean;
      audioPps: number;
      height: number;
      fps: number;
    }>;
  }> = [];
  let before = await senderBytes(sender.page);
  let audioBefore = await Promise.all(viewers.map((viewer) => viewerReceives(viewer.page)));
  for (let at = 0; at < WINDOW_MS; at += SAMPLE_MS) {
    await sender.page.waitForTimeout(SAMPLE_MS);
    const now = await senderBytes(sender.page);
    const seen = await Promise.all(viewers.map((viewer) => viewerReceives(viewer.page)));
    const seconds = (now.at - before.at) / 1000;
    samples.push({
      totalBps: Math.round(((now.total - before.total) * 8) / seconds),
      audioBps: Math.round(((now.audio - before.audio) * 8) / seconds),
      // Development builds expose the budget's state.
      budget: await sender.page.evaluate(() => {
        const budget = (globalThis as { __wgwMeshBudget?: { state: () => unknown } })
          .__wgwMeshBudget;
        return budget?.state() ?? null;
      }),
      viewers: viewers.map((viewer, i) => ({
        user: viewer.user,
        pinned: pinned.includes(viewer),
        audioPps: Math.round(
          ((seen[i]?.audioPackets ?? 0) - (audioBefore[i]?.audioPackets ?? 0)) / seconds,
        ),
        height: seen[i]?.height ?? 0,
        fps: seen[i]?.fps ?? 0,
      })),
    });
    before = now;
    audioBefore = seen;
  }
  const totals = samples.map((sample) => sample.totalBps);
  const average = Math.round(totals.reduce((a, b) => a + b, 0) / totals.length);
  const audioGaps = samples.flatMap((sample) =>
    sample.viewers.filter((viewer) => viewer.audioPps < 30).map((viewer) => viewer.user),
  );
  const last = samples.at(-1);
  const pinnedHeight = Math.min(
    ...(last?.viewers.filter((viewer) => viewer.pinned).map((viewer) => viewer.height) ?? [0]),
  );
  const gridHeight = Math.max(
    ...(last?.viewers.filter((viewer) => !viewer.pinned).map((viewer) => viewer.height) ?? [0]),
  );
  const result = {
    uplinkBps: UPLINK_BPS,
    averageTotalBps: average,
    peakTotalBps: Math.max(...totals),
    audioGaps,
    pinnedHeight,
    gridHeight,
    noVideo: last?.viewers.filter((viewer) => viewer.fps === 0).map((viewer) => viewer.user),
    samples,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  test.info().annotations.push({
    type: "result",
    description: JSON.stringify({ ...result, samples: undefined }),
  });
  try {
    // Within the shaped uplink (5% for the TURN framing it counts).
    if (average > UPLINK_BPS * 1.05) throw new Error(`average upload ${average} bps`);
    if (audioGaps.length > 0) throw new Error(`audio gaps: ${audioGaps.join(", ")}`);
    if (pinnedHeight < gridHeight) {
      throw new Error(`pinned ${pinnedHeight}p below a grid view's ${gridHeight}p`);
    }
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});
