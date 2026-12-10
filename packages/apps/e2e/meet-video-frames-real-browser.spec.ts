import fs from "node:fs";
import path from "node:path";
import { expect, resetApiBudgetAfterSetup, test } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  clickCallButton,
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  cameraOff,
  closeCallChat,
  deleteTeam,
  pinTile,
  relayTreeInit,
  tilePlays,
  tileSource,
  treeState,
} from "./helpers/meet-relay-tree";
import {
  framesState,
  freezeReport,
  pageNow,
  smallTreeInit,
  startFreezeWatch,
} from "./helpers/meet-video-frames";
import {
  latencyInit,
  percentile,
  startLatencyProbe,
  stopLatencyProbe,
} from "./helpers/meet-latency";
import {
  asPage,
  clickButton,
  openRealBrowser,
  openRealCallTab,
  pinTileReal,
  syntheticMediaInit,
  firefoxPaintedFramesInit,
  safariShownFramesInit,
  tapPeerConnectionsInit,
  waitForButton,
  type RealBrowser,
  type RealBrowserKind,
} from "./helpers/meet-real-browser";

/**
 * Manual measurement for #2640, skipped unless `WGW_MEET_REAL_BROWSER` is
 * `firefox` or `safari`: that real browser is one person in a 5-person call
 * on a development build (frames on), as the speaker ("Hint 1", the only
 * camera on) or as a viewer. The other four are headless Chromium. The small
 * tree override makes the tree kick in above one viewer; the real browser
 * gets no relay override, so as a viewer it is a child or a direct viewer,
 * never a relay. See `helpers/meet-real-browser.ts` for how each browser is
 * driven, and why Safari needs the screen on.
 *
 *   WGW_MEET_REAL_BROWSER=firefox WGW_MEET_REAL_ROLE=viewer \
 *   WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-video-frames-real-browser.spec.ts
 *
 * Reports the codec picked, the speaker's encode time (p50/p90 from the
 * encoder), the real browser's delay p50/p95, lip sync (probe and carrier),
 * fps, freezes, its role in the tree, and `AudioContext.outputLatency`.
 * Optional: `WGW_MEET_REAL_ROLE` (`speaker` or `viewer`, default `viewer`),
 * `WGW_MEET_REAL_PORT` (BiDi or safaridriver port, default 9651),
 * `WGW_MEET_MEASURE_SETTLE_S` (20), `WGW_MEET_MEASURE_WINDOW_S` (30),
 * `WGW_MEET_MEASURE_OUT` (default `test-results/meet-video-frames-real`).
 */

const KIND = process.env.WGW_MEET_REAL_BROWSER as RealBrowserKind | undefined;
const ROLE = (process.env.WGW_MEET_REAL_ROLE ?? "viewer") as "speaker" | "viewer";
const PORT = Number(process.env.WGW_MEET_REAL_PORT ?? 9651);
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 20) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 30) * 1000;
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-video-frames-real");
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const SPEAKER = "Hint 1";
const PEOPLE = 5;

test.skip(KIND !== "firefox" && KIND !== "safari", "manual: set WGW_MEET_REAL_BROWSER");
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream=fps=30",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
});

/** Same keys as `MEET_RELAY_DEV_OVERRIDE_KEY` and `MEET_RELAY_DEV_KICK_IN_KEY`. */
// WGW_MEET_REAL_FIXED_BUDGET=1 also gives the real browser the dev relay override
// (a fixed outgoing budget): Firefox reports no availableOutgoingBitrate, so as a
// speaker it never plans a tree without it.
const DEV_KEYS: Record<string, string> = {
  "wgw.dev.meetRelayKickIn": "1",
  ...(process.env.WGW_MEET_REAL_FIXED_BUDGET === "1" ? { "wgw.dev.meetRelayTree": "1" } : {}),
};

test(`real ${KIND ?? "browser"} as ${ROLE} in a frames call`, async ({ browser }) => {
  test.setTimeout(600_000);
  const kind = KIND as RealBrowserKind;
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const realIndex = ROLE === "speaker" ? 1 : PEOPLE - 1;
  const group = `e2e-frames-real-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  resetApiBudgetAfterSetup();
  const tabs: CallTab[] = [];
  let real: RealBrowser | null = null;
  try {
    for (const [index, user] of users.entries()) {
      if (index === realIndex) continue;
      tabs.push(
        await openCallTab(browser, user, channelId, {
          viewport: { width: 1280, height: 800 },
          beforeOpen: async (context) => {
            await relayTreeInit(true)(context);
            await smallTreeInit(1)(context);
            await latencyInit(index === 1)(context);
          },
        }),
      );
    }
    real = await openRealBrowser(kind, PORT);
    if (kind === "safari") await real.addInitScript(syntheticMediaInit);
    await real.addInitScript(tapPeerConnectionsInit);
    if (kind === "firefox") await real.addInitScript(firefoxPaintedFramesInit);
    if (kind === "safari") await real.addInitScript(safariShownFramesInit);
    // WGW_MEET_REAL_CHILD=1: report 4 cores, so the real browser announces relay-cap
    // {ok: false} and can only be a child (it receives frames instead of direct RTP).
    if (process.env.WGW_MEET_REAL_CHILD === "1") {
      await real.addInitScript(() => {
        Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 4 });
      });
    }
    if (process.env.WGW_MEET_REAL_RTC_DEBUG === "1") {
      await real.addInitScript(() => {
        (window as unknown as { __WGW_RTC_TEST_OVERRIDES__: unknown }).__WGW_RTC_TEST_OVERRIDES__ =
          {
            debug: true,
          };
      });
    }
    // latencyInit only adds an init script; hand it to the real browser.
    const realBrowser = real;
    await latencyInit(realIndex === 1)({
      addInitScript: (fn: (arg: unknown) => void, arg: unknown) =>
        realBrowser.addInitScript(fn, arg),
    } as never);
    const realUser = users[realIndex] as string;
    await openRealCallTab(real, APP, realUser, channelId, DEV_KEYS);

    // The owner starts the call; the others join in order, the real browser in its own place.
    await startCall(tabs.slice(0, realIndex));
    await clickButton(real, "Join", 60_000);
    await waitForButton(real, "Leave");
    for (const tab of tabs.slice(realIndex)) await clickCallButton(tab, "Join");

    const realPage = asPage(real);
    const speakerPage = realIndex === 1 ? realPage : (tabs[1] as CallTab).page;
    // tab.user is the username (e2e-hint-1); SPEAKER is the display name on the tile.
    const viewerTabs = tabs.filter((tab) => tab.user !== users[1]);
    for (const tab of viewerTabs) {
      await cameraOff(tab.page);
      await closeCallChat(tab.page);
      await pinTile(tab.page, SPEAKER);
    }
    if (ROLE === "viewer") {
      await clickButton(real, "Disable video");
      await waitForButton(real, "Enable video");
      await clickButton(real, "Close chat", 5_000).catch(() => {});
      const realBrowser = real;
      await pinTileReal(real, SPEAKER).catch(async (error: unknown) => {
        const channels = await realBrowser.evaluate(async () => {
          const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
          const out: string[] = [];
          for (const pc of all) {
            const stats = await pc.getStats();
            const dcs: string[] = [];
            stats.forEach((r: Record<string, unknown>) => {
              if (r.type === "data-channel")
                dcs.push(`${r.label}:${r.state}:${r.messagesReceived}`);
            });
            out.push(`${pc.sctp?.state ?? "no-sctp"} [${dcs.join(" ")}]`);
          }
          return out;
        });
        console.log("real channels", JSON.stringify(channels));
        const dump = await realBrowser.evaluate(() => ({
          url: location.href,
          visibility: document.visibilityState,
          buttons: [...document.querySelectorAll("button")]
            .map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim())
            .slice(0, 60),
          tiles: [...document.querySelectorAll(".meet-peer-tile")].map(
            (tile) => tile.querySelector(".meet-peer-tile__name")?.textContent,
          ),
          pcs: ((window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []).map(
            (pc) => `${pc.connectionState}/${pc.iceConnectionState}`,
          ),
        }));
        console.log("pin failed", JSON.stringify(dump));
        console.log("real console", JSON.stringify(realBrowser.console.slice(-80)));
        fs.mkdirSync(OUT, { recursive: true });
        fs.writeFileSync(path.join(OUT, `pin-fail-${kind}.png`), await realBrowser.screenshot());
        throw error;
      });
    } else {
      await clickButton(real, "Close chat", 5_000).catch(() => {});
    }
    const viewerPages = [
      ...viewerTabs.map((tab) => tab.page),
      ...(ROLE === "viewer" ? [realPage] : []),
    ];
    for (const page of viewerPages) {
      await expect
        .poll(() => tilePlays(page, SPEAKER, "any"), { timeout: 120_000 })
        .toBe(true)
        .catch(async (error: unknown) => {
          const realBrowser = real as RealBrowser;
          const dump = {
            who: page === realPage ? kind : "chromium",
            source: await tileSource(page, SPEAKER),
            tree: await treeState(page),
            pcs: await page.evaluate(() =>
              ((window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []).map((pc) => ({
                state: pc.connectionState,
                ice: pc.iceConnectionState,
                receivers: pc.getReceivers().map((r) => `${r.track?.kind}:${r.track?.readyState}`),
              })),
            ),
            tiles: await realBrowser.evaluate(() =>
              [...document.querySelectorAll(".meet-peer-tile")].map((tile) => ({
                name: tile.querySelector(".meet-peer-tile__name")?.textContent,
                video: !!tile.querySelector("video"),
                media: tile.querySelector(".meet-peer-tile__media")?.className,
              })),
            ),
          };
          console.log("tile never played", JSON.stringify(dump));
          console.log("real console", JSON.stringify(realBrowser.console.slice(-80)));
          const speakerDump = await treeState(speakerPage).catch(() => null);
          console.log("speaker tree", JSON.stringify(speakerDump));
          fs.mkdirSync(OUT, { recursive: true });
          if (page !== realPage) {
            await page
              .screenshot({ path: path.join(OUT, `tile-fail-chromium.png`) })
              .catch(() => {});
            const rtcLog = await page.evaluate(() =>
              [...document.querySelectorAll(".meet-peer-tile")].map((tile) =>
                tile.outerHTML.slice(0, 400),
              ),
            );
            console.log("tile html", JSON.stringify(rtcLog));
          }
          throw error;
        });
    }
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    const speakerState = await framesState(speakerPage);
    const speakerId = (await treeState(speakerPage))?.me ?? "";
    for (const page of viewerPages) await startLatencyProbe(page, SPEAKER);
    for (const page of viewerPages) await startFreezeWatch(page, SPEAKER);
    const from = await Promise.all(viewerPages.map((page) => pageNow(page)));
    await new Promise((resolve) => setTimeout(resolve, WINDOW_MS));
    const freezes = await Promise.all(viewerPages.map((page, i) => freezeReport(page, from[i])));
    const latency = await Promise.all(viewerPages.map((page) => stopLatencyProbe(page)));
    const sources = await Promise.all(
      viewerPages.map(async (page) => (await tileSource(page, SPEAKER)).source),
    );
    const plan = await treeState(speakerPage);
    const realId = (await treeState(realPage))?.me ?? "";
    const realRole = Object.keys(plan?.relays ?? {}).includes(realId)
      ? "relay"
      : Object.values(plan?.relays ?? {})
            .flat()
            .includes(realId)
        ? "child"
        : realIndex === 1
          ? "speaker"
          : "direct";
    const realState = await framesState(realPage);
    const outputLatency = await real.evaluate(async () => {
      const context = new AudioContext();
      await context.resume().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 300));
      const value = context.outputLatency ?? null;
      void context.close();
      return value;
    });
    const rows = viewerPages.map((page, i) => {
      const samples = latency[i]!;
      const v = percentile(samples.video, 50);
      const a = percentile(samples.audio, 50);
      return {
        who: page === realPage ? `${kind} (real)` : "chromium",
        source: sources[i],
        frames: samples.video.length,
        p50: v,
        p95: percentile(samples.video, 95),
        audioP50: a,
        lipSync: v === null || a === null ? null : v - a,
        fps: Math.round((freezes[i]?.fps ?? 0) * 10) / 10,
        freezes: freezes[i]?.freezes ?? 0,
        longestMs: freezes[i]?.longestMs ?? 0,
      };
    });
    const result = {
      browser: kind,
      role: ROLE,
      ua: await real.evaluate(() => navigator.userAgent),
      realRole,
      plan: plan?.relays ?? {},
      choice: speakerState?.sending.choice ?? null,
      // The encode-cost gate's remembered p90 (ms) per codec and size on the speaker.
      encodeCostP90: await speakerPage.evaluate(() => {
        const raw = localStorage.getItem("wgw.rtc.frames.encodeCost.v1");
        return raw ? (JSON.parse(raw) as unknown) : null;
      }),
      realReceiving: realState?.receiving[speakerId] ?? null,
      outputLatencyS: outputLatency,
      viewers: rows,
    };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(
      path.join(OUT, `${kind}-${ROLE}-${Date.now()}.json`),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
    test.info().annotations.push({ type: "result", description: JSON.stringify(result) });
  } finally {
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await real?.close().catch(() => {});
    await deleteTeam(group);
  }
});
