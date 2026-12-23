import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import { phoneCallButton } from "./helpers/meet-android-phone";
import { deleteTeam } from "./helpers/meet-relay-tree";
import {
  encoderLimits,
  hintUsers,
  linkStats,
  openCallTab,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";

/**
 * The call grid (one scrolling list, a tile per person, on every device):
 * what each viewer decodes, also at several scroll positions, how fast a
 * tile scrolled in shows a picture, and what a sender uploads, with every tab
 * at a phone size or at a desktop size. A measurement for main against a
 * branch, with screenshots, not a check:
 *
 *   WGW_MEET_PHONE_GRID=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-call-grid-measure.spec.ts
 *
 * Serve a build with the dev hooks (`define: { "import.meta.env.DEV": "true" }`).
 * Options: WGW_MEET_PHONE_GRID_PEOPLE (12), _VIEW (phone | desktop), _TILES
 * (empty: no pin; a number pins `wgw.dev.meetVisibleTiles`, the first
 * screen's remote tiles, so a desktop grid of few people scrolls too), _OUT
 * (JSON), _SHOTS (folder).
 */

const RUN = process.env.WGW_MEET_PHONE_GRID === "1";
const env = (key: string, fallback: string) =>
  process.env[`WGW_MEET_PHONE_GRID_${key}`] ?? fallback;
const PEOPLE = Number(env("PEOPLE", "12"));
const TILES = env("TILES", "");
const VIEW = env("VIEW", "phone");
const OUT = env("OUT", path.join("test-results", "meet-phone-grid.json"));
const SHOTS = env("SHOTS", path.join("test-results", "meet-phone-grid"));
// An iPhone in Safari with its bars: two full rows and part of the third.
const PHONE = { width: 390, height: 664 };
// A laptop browser window; the chat panel beside the call.
const DESKTOP = { width: 1440, height: 900 };
const VIEWPORT = VIEW === "desktop" ? DESKTOP : PHONE;
const DPR = VIEW === "desktop" ? 1 : 2;

test.skip(!RUN, "manual measurement: set WGW_MEET_PHONE_GRID=1");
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

async function micOff(page: Page): Promise<void> {
  await page
    .getByRole("button", { name: "Disable audio" })
    .first()
    .evaluate((node) => (node as HTMLButtonElement).click());
  await page.getByRole("button", { name: "Enable audio" }).waitFor({ timeout: 15_000 });
}

type Decoding = {
  /** Links whose inbound video decoded frames in the window. */
  rtpDecoding: number;
  /** Video elements in view that showed new frames in the window. */
  shownPlaying: number;
  videos: number;
  overflowLabel: string | null;
  /** Video bytes received per second, all links (kbps). */
  videoInKbps: number;
  /** Inbound frame height of each link that decoded in the window, smallest first. */
  inHeights: number[];
  /** Animation frames the page gets in one second (60 when it renders, less when throttled). */
  rafPerS: number;
};

async function decoding(page: Page, ms: number): Promise<Decoding> {
  const frames = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("video")].map(
        (video) => video.getVideoPlaybackQuality().totalVideoFrames,
      ),
    );
  const links0 = await linkStats(page);
  const f0 = await frames();
  const t0 = Date.now();
  await page.waitForTimeout(ms);
  const links1 = await linkStats(page);
  const seconds = (Date.now() - t0) / 1000;
  const shown = await page.evaluate((before) => {
    return [...document.querySelectorAll("video")].filter((video, index) => {
      const rect = video.getBoundingClientRect();
      const inView = rect.width > 2 && rect.height > 2 && rect.bottom > 0 && rect.top < innerHeight;
      return inView && video.getVideoPlaybackQuality().totalVideoFrames > (before[index] ?? 0);
    }).length;
  }, f0);
  const key = (link: { local: string; remote: string }) => `${link.local}|${link.remote}`;
  const before = new Map(links0.map((link) => [key(link), link]));
  let rtpDecoding = 0;
  let bytes = 0;
  const inHeights: number[] = [];
  for (const link of links1) {
    const was = before.get(key(link));
    if ((link.in?.framesDecoded ?? 0) > (was?.in?.framesDecoded ?? 0)) {
      rtpDecoding += 1;
      inHeights.push(link.in?.height ?? 0);
    }
    bytes += (link.in?.bytes ?? 0) - (was?.in?.bytes ?? 0);
  }
  return {
    rtpDecoding,
    shownPlaying: shown,
    videos: await page.locator("video").count(),
    overflowLabel: await page
      .locator(".meet-call-phone__overflow")
      .getAttribute("aria-label")
      .catch(() => null),
    videoInKbps: Math.round((bytes * 8) / seconds / 1000),
    inHeights: inHeights.sort((a, b) => a - b),
    rafPerS: await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let frames = 0;
          const start = performance.now();
          const tick = (now: number) => {
            frames += 1;
            if (now - start < 1000) requestAnimationFrame(tick);
            else resolve(frames);
          };
          requestAnimationFrame(tick);
          setTimeout(() => resolve(frames), 3000);
        }),
    ),
  };
}

/**
 * Scroll the grid to the end and time, for each tile that was wholly below
 * the view, its first new frame and its first frame of at least 180 px (ms
 * after the scroll; null when none came within 8 s).
 */
async function scrollIn(page: Page) {
  return page.evaluate(async () => {
    const grid = document.querySelector<HTMLElement>(".meet-call-scroll-grid");
    if (!grid) return null;
    const bottom = grid.getBoundingClientRect().bottom;
    const away = [...grid.querySelectorAll<HTMLVideoElement>("li video")].filter(
      (video) => video.getBoundingClientRect().top >= bottom,
    );
    const t0 = performance.now();
    grid.scrollTop = grid.scrollHeight;
    const tiles = await Promise.all(
      away.map(
        (video) =>
          new Promise<{ firstMs: number | null; sharpMs: number | null; height: number }>(
            (resolve) => {
              let firstMs: number | null = null;
              const timer = setTimeout(
                () => resolve({ firstMs, sharpMs: null, height: video.videoHeight }),
                8000,
              );
              const tick: VideoFrameRequestCallback = (now, meta) => {
                if (firstMs === null) firstMs = Math.round(now - t0);
                if (meta.height >= 180) {
                  clearTimeout(timer);
                  resolve({ firstMs, sharpMs: Math.round(now - t0), height: meta.height });
                  return;
                }
                video.requestVideoFrameCallback(tick);
              };
              video.requestVideoFrameCallback(tick);
            },
          ),
      ),
    );
    return { away: away.length, tiles };
  });
}

/** The tab's outbound video: kbps over `ms`, and how many links send video at all. */
async function upload(page: Page, ms: number) {
  const sum = (links: Awaited<ReturnType<typeof linkStats>>) =>
    links.reduce((total, link) => total + (link.out?.bytes ?? 0), 0);
  const before = await linkStats(page);
  const t0 = Date.now();
  await page.waitForTimeout(ms);
  const after = await linkStats(page);
  const seconds = (Date.now() - t0) / 1000;
  const key = (link: { local: string; remote: string }) => `${link.local}|${link.remote}`;
  const was = new Map(before.map((link) => [key(link), link]));
  const perLink = after.map((link) => ({
    active: link.params?.active ?? null,
    kbps: Math.round(
      (((link.out?.bytes ?? 0) - (was.get(key(link))?.out?.bytes ?? 0)) * 8) / seconds / 1000,
    ),
    height: link.out?.height ?? 0,
    encodedFps:
      Math.round(
        (((link.out?.framesEncoded ?? 0) - (was.get(key(link))?.out?.framesEncoded ?? 0)) /
          seconds) *
          10,
      ) / 10,
  }));
  return {
    limits: await encoderLimits(page),
    kbps: Math.round(((sum(after) - sum(before)) * 8) / seconds / 1000),
    sendingLinks: perLink.filter((link) => link.kbps > 20).length,
    perLink,
  };
}

test("call grid: decoders per viewer, scroll-in and the sender's upload", async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const group = `e2e-phone-grid-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const tabs: CallTab[] = [];
  fs.mkdirSync(SHOTS, { recursive: true });
  try {
    for (const user of users) {
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: VIEWPORT,
          dpr: DPR,
          beforeOpen: async (context) => {
            if (!TILES) return;
            await context.addInitScript(
              (tiles) => localStorage.setItem("wgw.dev.meetVisibleTiles", tiles),
              TILES,
            );
          },
        }),
      );
    }
    // On a phone the channel list can cover the call buttons: click them directly.
    for (const [index, tab] of tabs.entries()) {
      await phoneCallButton(tab.page, index === 0 ? "Meet" : "Join");
    }
    for (const tab of tabs) await micOff(tab.page);
    const viewer = tabs[0] as CallTab;
    const sender = tabs.find((tab) => tab.user === "e2e-hint-1") as CallTab;
    // Everyone joined and links settled.
    await expect
      .poll(
        async () => (await linkStats(viewer.page)).filter((l) => l.state === "connected").length,
        {
          timeout: 120_000,
          message: "the viewer is connected to everyone",
        },
      )
      .toBe(PEOPLE - 1);
    await viewer.page.waitForTimeout(20_000);
    await viewer.page.screenshot({ path: path.join(SHOTS, "viewer-top.png") });

    const viewers = tabs.filter((tab) => tab !== sender);
    const perViewer: Array<Decoding & { user: string }> = [];
    for (const tab of viewers)
      perViewer.push({ user: tab.user, ...(await decoding(tab.page, 4000)) });
    const senderUpload = await upload(sender.page, 10_000);

    // Scroll the viewer's grid to the end: tiles that were away come back.
    const viewerBefore = await decoding(viewer.page, 4000);
    const scrolledIn = await scrollIn(viewer.page);
    const scrolled = scrolledIn !== null;
    if (scrolled) {
      await viewer.page.waitForTimeout(3000);
      await viewer.page.screenshot({ path: path.join(SHOTS, "viewer-scrolled.png") });
    }
    const afterScroll = await decoding(viewer.page, 4000);

    // Scroll through the grid: at each position, how many links decode and at
    // what height (in view full, partly in view small, the row below 90p).
    const sweep: Array<{ at: number; rtpDecoding: number; inHeights: number[] }> = [];
    for (const at of [0, 0.33, 0.66, 1]) {
      await viewer.page.evaluate((share) => {
        const grid = document.querySelector<HTMLElement>(".meet-call-scroll-grid");
        if (grid) grid.scrollTop = share * (grid.scrollHeight - grid.clientHeight);
      }, at);
      await viewer.page.waitForTimeout(3500);
      const row = await decoding(viewer.page, 2500);
      sweep.push({ at, rtpDecoding: row.rtpDecoding, inHeights: row.inHeights });
    }

    const result = {
      people: PEOPLE,
      view: VIEW,
      tiles: TILES,
      perViewer,
      senderUpload,
      scrolled,
      viewerBefore,
      scrolledIn,
      afterScroll,
      sweep,
      maxRtpDecoding: Math.max(...perViewer.map((row) => row.rtpDecoding)),
      maxShownPlaying: Math.max(...perViewer.map((row) => row.shownPlaying)),
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    test.info().annotations.push({
      type: "result",
      description: JSON.stringify({ ...result, perViewer: undefined }),
    });
  } finally {
    for (const tab of tabs) {
      await tab.page
        .getByRole("button", { name: "Leave" })
        .first()
        .click({ timeout: 3000 })
        .catch(() => {});
    }
    for (const tab of tabs) await tab.context.close().catch(() => {});
  }
});
