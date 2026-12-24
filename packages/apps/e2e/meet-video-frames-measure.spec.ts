import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  expect,
  resetApiBudgetAfterSetup,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  clickCallButton,
  hintUsers,
  openCallTab,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import {
  cameraOff,
  closeCallChat,
  deleteTeam,
  pinTile,
  relayFramesSent,
  relayTreeInit,
  setRelaySwitch,
  tilePlays,
  tileSource,
  treeState,
} from "./helpers/meet-relay-tree";
import {
  faults,
  framesState,
  freezeReport,
  pageNow,
  startFreezeWatch,
  type FramesState,
  type FreezeReport,
  type LinkOutStats,
} from "./helpers/meet-video-frames";
import {
  latencyInit,
  percentile,
  startLatencyProbe,
  stopLatencyProbe,
  type LatencySamples,
} from "./helpers/meet-latency";
import {
  closePhoneTab,
  connectPhone,
  dumpPhone,
  openPhoneTab,
  phoneCallButton,
  phoneCallCpuMs,
  phoneChromeInFront,
  phoneCameraOff,
  phoneFacts,
  phoneHealth,
  phoneLinks,
  phoneProfile,
  phoneRenderDiag,
  renderDiagInit,
  phonePin,
  phoneTotalCpu,
  syncPhoneClock,
  phoneFrameReport,
  startPhoneFrameWatch,
  type PhoneFrames,
  type PhoneHealth,
  type PhoneLinks,
} from "./helpers/meet-android-phone";
import { fakeScreen, readableText, screenMode } from "./helpers/meet-share-probe";

/**
 * Manual measurement for the video frames release gate (#2640), skipped
 * unless `WGW_MEET_MEASURE=1`. One speaker ("Hint 1", the only camera on)
 * pinned by everyone else, 10 and 12 people, on one machine. Each person
 * runs in a browser of their own, so CPU is read per person from Chrome's
 * own process list (`SystemInfo.getProcessInfo`: renderer, GPU and utility
 * processes, the codec worker included).
 *
 * Carriers, one call each:
 * - `vp8`, `vp9`: frames on (a development build serves `videoFrames`), the
 *   relay switch off, as on an edge build. Headless Chrome reports VP9
 *   decoding as not power-efficient, so every receiver would announce VP8
 *   only; `vp9` makes each tab report VP9 as efficient and `vp8` reports it
 *   as not, so the codec choice picks the codec under test.
 * - `rtp`: the re-encode tree of #2562 for the same-day comparison: the
 *   relay switch on and the join result's `videoFrames` set to false.
 *
 * Phases per frames call, in order, in one call: `steady`, `loss` (10% of the
 * unreliable messages dropped on the speaker's frames links: relays copy what
 * arrives, so every frames viewer sees about 10%), `slow` (one relayed child's link at 250 kbps), `pause` (one relay
 * passes nothing on for 2 s). The `rtp` call runs `steady` only: the fault
 * hooks belong to the frames path.
 *
 * Per phase: camera-to-screen delay p50/p95 (barcode probe, direct and
 * relayed), lip sync two ways (the probe's video − audio, and the carrier's
 * own report), fps, freezes and the longest gap per viewer, CPU of the
 * speaker, the relays and the viewers, video kbps in per viewer (RTP and the
 * frames channels together), the codec picked and how often the speaker's
 * encode-cost gate moved it back to RTP.
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-video-frames-measure.spec.ts
 *
 * Optional: `WGW_MEET_MEASURE_PEOPLE` (default `10,12`),
 * `WGW_MEET_MEASURE_CARRIERS` (default `vp8,vp9,rtp`),
 * `WGW_MEET_MEASURE_PHASES` (default `steady,loss,slow,pause`),
 * `WGW_MEET_MEASURE_SETTLE_S` (default 20), `WGW_MEET_MEASURE_WINDOW_S`
 * (default 20; `pause` always runs 8 s), `WGW_MEET_MEASURE_MAX_LOAD` (before each
 * call, wait until this machine's 1-minute load average is below it; a running
 * call loads the machine itself, so phases inside a call do not wait),
 * `WGW_MEET_MEASURE_OUT` (default `test-results/meet-video-frames`).
 *
 * A real Android phone in the call (#2640): `WGW_MEET_MEASURE_PHONE=viewer`
 * makes the last person the phone, `speaker` makes the speaker the phone.
 * `WGW_MEET_PHONE_BASE` is the app as the phone opens it
 * (`http://localhost:<app port>` behind `adb reverse`), `WGW_MEET_PHONE_CDP`
 * its Chrome (default `http://127.0.0.1:9222` behind `adb forward`), and
 * `WGW_MEET_PHONE_TILES` sets its visible-tiles override (#2610). The phone
 * keeps its real codec answers and never gets the relay override (phones do
 * not relay). Its CPU comes from `/proc` over adb; battery, temperature and
 * thermal status from `dumpsys`. See `helpers/meet-android-phone.ts`.
 * Serve the phone a production build that keeps the dev hooks the stats read
 * (`vite build` with `define: { "import.meta.env.DEV": "true" }`, then
 * `vite preview`): the dev server is too slow on a phone to measure Meet.
 * Other switches: `WGW_MEET_PHONE_PIN` (0: no pin), `WGW_MEET_PHONE_QUIET_S`,
 * `WGW_MEET_PHONE_AFTER_S`, `WGW_MEET_MEASURE_CAMERAS`,
 * `WGW_MEET_MEASURE_CAMERA_FPS`, `WGW_MEET_MEASURE_SHARE_S`.
 *
 * Results: `.agents/specs/2630-meet-video-frames/measurements-2640.md`.
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const PEOPLE = (process.env.WGW_MEET_MEASURE_PEOPLE ?? "10,12").split(",").map(Number);
const CARRIERS = (process.env.WGW_MEET_MEASURE_CARRIERS ?? "vp8,vp9,rtp").split(",") as Carrier[];
const PHASES = (process.env.WGW_MEET_MEASURE_PHASES ?? "steady,loss,slow,pause").split(
  ",",
) as Phase[];
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 20) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 20) * 1000;
const PAUSE_WINDOW_MS = 8_000;
const MAX_LOAD = Number(process.env.WGW_MEET_MEASURE_MAX_LOAD ?? 0);
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-video-frames");
const SPEAKER = "Hint 1";
const PHONE = (process.env.WGW_MEET_MEASURE_PHONE ?? "") as "" | "viewer" | "speaker";
const PHONE_BASE = process.env.WGW_MEET_PHONE_BASE ?? "http://localhost:5740";
const PHONE_TILES = process.env.WGW_MEET_PHONE_TILES ?? "";
const PHONE_PIN = process.env.WGW_MEET_PHONE_PIN !== "0";
/** After a slow phase on the phone's link: seconds to watch its rung (back to main after 30 s). */
const PHONE_AFTER_MS = Number(process.env.WGW_MEET_PHONE_AFTER_S ?? 0) * 1000;
/** Viewers (not the phone) that keep their camera on, for the visible-tiles runs. */
const CAMERAS = Number(process.env.WGW_MEET_MEASURE_CAMERAS ?? 0);
/** Camera frame rate of every sender (the speaker's probe canvas and the fake cameras). */
const CAMERA_FPS = Number(process.env.WGW_MEET_MEASURE_CAMERA_FPS ?? 30);
/** After the phases: a desktop speaker shares a fake text screen for this long, seen on the phone. */
const SHARE_MS = Number(process.env.WGW_MEET_MEASURE_SHARE_S ?? 0) * 1000;
/** Seconds of per-thread CPU and a DevTools trace of the phone per phase, then 10 s of React render counts (0: off). */
const PHONE_PROFILE_S = Number(process.env.WGW_MEET_PHONE_PROFILE_S ?? 0);
/** Seconds before each phase's probes start: the phone's CPU and fps without the harness. */
const PHONE_QUIET_MS = Number(process.env.WGW_MEET_PHONE_QUIET_S ?? 20) * 1000;
const VIEWPORT = { width: 1280, height: 800 };

type Carrier = "vp8" | "vp9" | "rtp";
type Hop = "direct" | "relay" | "child";
const HOPS: readonly Hop[] = ["direct", "relay", "child"];
type Phase = "steady" | "loss" | "slow" | "pause";

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** Before the page opens: what this tab says it decodes power-efficiently. */
function decodeInit(carrier: Carrier) {
  return async (context: BrowserContext): Promise<void> => {
    if (carrier === "rtp") return;
    await context.addInitScript((vp9) => {
      const caps = navigator.mediaCapabilities;
      const original = caps.decodingInfo.bind(caps);
      caps.decodingInfo = async (config) => {
        const info = await original(config);
        const type = config.video?.contentType ?? "";
        if (/vp9|vp09/i.test(type)) {
          return { ...info, supported: vp9 || info.supported, powerEfficient: vp9, smooth: true };
        }
        return info;
      };
    }, carrier === "vp9");
  };
}

/** Before the page opens: the join result says `videoFrames: false` (the re-encode tree). */
function framesOffInit() {
  return async (context: BrowserContext): Promise<void> => {
    // The join is a POST to the room's `/participants`.
    await context.route(/\/participants(\?|$)/, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      const body = (await response.json().catch(() => null)) as {
        rtc?: { limits?: Record<string, unknown> };
      } | null;
      if (!body?.rtc?.limits) return route.fulfill({ response });
      body.rtc.limits.videoFrames = false;
      await route.fulfill({ response, json: body });
    });
  };
}

/** CPU time of every process of this browser, ms. */
async function browserCpuMs(browser: Browser): Promise<number> {
  const session = await browser.newBrowserCDPSession();
  try {
    const info = (await session.send("SystemInfo.getProcessInfo")) as {
      processInfo: Array<{ type: string; id: number; cpuTime: number }>;
    };
    return info.processInfo.reduce((sum, entry) => sum + entry.cpuTime * 1000, 0);
  } finally {
    await session.detach().catch(() => {});
  }
}

type Bytes = { videoOut: number; videoIn: number; framesOut: number; framesIn: number };

/** Video bytes over RTP and over the frames channels (`vkey`, `vdelta`), every live connection. */
async function tabBytes(page: Page): Promise<Bytes> {
  return page.evaluate(async () => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const totals = { videoOut: 0, videoIn: 0, framesOut: 0, framesIn: 0 };
    for (const pc of all) {
      if (pc.connectionState === "closed") continue;
      (await pc.getStats()).forEach((r: Record<string, unknown>) => {
        if (r.type === "outbound-rtp" && r.kind === "video") {
          totals.videoOut += Number(r.bytesSent ?? 0);
        }
        if (r.type === "inbound-rtp" && r.kind === "video") {
          totals.videoIn += Number(r.bytesReceived ?? 0);
        }
        if (r.type === "data-channel" && (r.label === "vkey" || r.label === "vdelta")) {
          totals.framesOut += Number(r.bytesSent ?? 0);
          totals.framesIn += Number(r.bytesReceived ?? 0);
        }
      });
    }
    return totals;
  });
}

type Delay = {
  viewers: number;
  frames: number;
  p50: number | null;
  p95: number | null;
  audioP50: number | null;
  /** Median over viewers of (video p50 − audio p50): above zero, video is behind. */
  lipSync: number | null;
  /** Largest |video p50 − audio p50| over these viewers. */
  lipSyncWorst: number | null;
};

function delayOf(samples: LatencySamples[]): Delay | null {
  if (samples.length === 0) return null;
  const video = samples.flatMap((s) => s.video);
  const offsets = samples
    .map((s) => {
      const v = percentile(s.video, 50);
      const a = percentile(s.audio, 50);
      return v === null || a === null ? null : v - a;
    })
    .filter((value): value is number => value !== null);
  return {
    viewers: samples.length,
    frames: video.length,
    p50: percentile(video, 50),
    p95: percentile(video, 95),
    audioP50: percentile(
      samples.flatMap((s) => s.audio),
      50,
    ),
    lipSync: percentile(offsets, 50),
    lipSyncWorst: offsets.length ? Math.max(...offsets.map((o) => Math.abs(o))) : null,
  };
}

type PhaseRow = {
  people: number;
  carrier: Carrier;
  phase: Phase;
  battery: string;
  loadBefore: number;
  loadAfter: number;
  relays: number;
  children: number;
  codec: string;
  speakerCarrier: string;
  speakerCpuMsPerS: number;
  relayCpuMsPerS: number;
  viewerCpuMsPerS: number;
  speakerOutKbps: number;
  relayOutKbps: number;
  /** Video in per viewer, kbps, per hop (see `delay`). */
  directInKbps: number;
  relayInKbps: number;
  childInKbps: number;
  /**
   * By how the viewer got the speaker: `direct` RTP from the speaker,
   * `relay` (a relay's own picture: frames, or RTP with the tree on, straight
   * from the speaker), `child` (through a relay, the second hop).
   */
  delay: Record<Hop, Delay | null>;
  /** The frames carrier's own lip sync report per hop (median, worst over viewers), ms. */
  carrierLipSync: Record<Hop, { median: number | null; worst: number | null; viewers: number }>;
  fps: { min: number; median: number };
  freezes: number;
  longestMs: number;
  recoveryMedianMs: number | null;
  fallbacks: string[];
  /** The speaker's codec choice and key asks during the phase, about once a second. */
  speakerTimeline: Array<{ s: number; choice: string; keyAsks: number; keysSent: number }>;
  /** The child or relay a fault was put on. */
  target: string | null;
  /**
   * The slowed child: fps and whether it was still on its relay after; when it
   * stepped down (small rung or direct video, #2727) and its fps from then on.
   */
  slowChild: {
    fps: number;
    longestMs: number;
    stillRelayed: boolean;
    step: "small" | "direct" | null;
    steppedMs: number | null;
    fpsAfterStep: number | null;
    /** When it left frames for direct video while limited; null when it stayed on frames. */
    directMs: number | null;
    trace: SlowTraceRow[];
    /**
     * While limited: frames the sender made per second (from seq steps) and the
     * share of them the child showed. Null when the stream started over.
     */
    senderFps: number | null;
    shownShare: number | null;
  } | null;
  /** Children of the paused relay: longest gap, and how many were back on direct video. */
  pausedChildren: { longestMs: number[]; direct: number } | null;
  /** The Android phone in this call, when there is one. */
  phone: PhoneRow | null;
};

type PhoneRow = {
  role: "viewer" | "speaker";
  hop: Hop | "speaker";
  before: PhoneHealth;
  after: PhoneHealth;
  /** The call tab's renderer plus Chrome's browser and GPU processes, ms of CPU per second (1000 = one core of 8). */
  chromeCpuMsPerS: number;
  /** The whole phone busy, % of all cores. */
  phoneBusyPct: number;
  fps: number | null;
  freezes: number | null;
  longestMs: number | null;
  delay: Delay | null;
  carrierLipSync: number | null;
  inKbps: number;
  outKbps: number;
  /** As speaker: the encode-cost gate's p90 (ms), the choice, the small rung open. */
  encodeP90Ms: number | null;
  choice: string | null;
  small: boolean | null;
  /** As viewer: the rung it asks for and the rung its tile shows, the codec it gets. */
  want: string | null;
  rung: number | null;
  codec: number | null;
  /** Video tiles playing on the phone. */
  tilesPlaying: number;
  /** As viewer, over the phase: the compositor's presented frames (fps and freezes the 20 ms sampler misreads). */
  presented: PhoneFrames | null;
  /**
   * Before the probes start: Chrome's CPU and the whole phone busy, and the fps
   * the speaker's tile showed (from its video's frame count), without the harness load.
   */
  quiet: {
    seconds: number;
    chromeCpuMsPerS: number;
    phoneBusyPct: number;
    fps: number | null;
    /** Frames shown per second over every video tile, and how many tiles play. */
    allTilesFps: number;
    /** The compositor's presented frames on the speaker's tile (requestVideoFrameCallback). */
    presented: PhoneFrames | null;
    tiles: number;
  } | null;
  /** The phone's clock minus this machine's, as the probe used it. */
  clock: { offsetMs: number; rttMs: number } | null;
  links: PhoneLinks;
  /** Chrome was the app in front at the end of the phase (a tab behind the home screen is throttled). */
  chromeInFront: boolean;
};

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const round = (value: number) => Math.round(value * 10) / 10;

type SlowTraceRow = {
  s: number;
  want: "main" | "small" | null;
  rung: number | null;
  shown: number | null;
  sent: number | null;
  /** The child's receiver counters per rung and its lip sync report (#2761). */
  rx: Record<string, Record<string, number | number[]>> | null;
  sync: unknown;
  relayed: boolean;
  /** The speaker's small encoder is open, and the rungs the relay sends the child. */
  speakerSmall: boolean | null;
  relayRungs: number[] | null;
  /** The relay's link-out per rung to the child, and what is queued there (#2761). */
  relayOut: Record<string, LinkOutStats> | null;
};

/** The rungs the relay sends `kid`, and its link-out counters per rung. */
async function relayView(
  relay: Person | null,
  kid: string | null,
): Promise<{ relayRungs: number[] | null; relayOut: Record<string, LinkOutStats> | null }> {
  if (!relay || !kid) return { relayRungs: null, relayOut: null };
  const relaying = (await framesState(relay.tab.page))?.relaying;
  return { relayRungs: relaying?.rungs[kid] ?? null, relayOut: relaying?.linkOut?.[kid] ?? null };
}

/** The child's frames shown and the sender's frames they stand for, for `sender` (#2727). */
async function shownSent(
  person: Person,
  sender: string,
): Promise<{ shown: number; sent: number; at: number } | null> {
  const received = (await framesState(person.tab.page))?.receiving[sender];
  return received ? { shown: received.shown, sent: received.sent, at: Date.now() } : null;
}

function shownSentRates(
  from: { shown: number; sent: number; at: number } | null,
  to: { shown: number; sent: number; at: number } | null,
): { senderFps: number | null; shownShare: number | null } {
  if (!from || !to || to.sent <= from.sent || to.shown < from.shown) {
    return { senderFps: null, shownShare: null };
  }
  const sent = to.sent - from.sent;
  return {
    senderFps: round((sent * 1000) / Math.max(1, to.at - from.at)),
    shownShare: Math.round(((to.shown - from.shown) / sent) * 100) / 100,
  };
}

function battery(): string {
  try {
    const out = execFileSync("pmset", ["-g", "batt"], { encoding: "utf8" });
    const source = /'(.+?)'/.exec(out)?.[1] ?? "?";
    const level = /(\d+)%/.exec(out)?.[1] ?? "?";
    return `${source === "Battery Power" ? "battery" : "AC"} ${level}%`;
  } catch {
    return "?";
  }
}

type Person = { browser: Browser; tab: CallTab; phone?: boolean };

/** CPU ms of a person's browser: Chrome's own process list, or `/proc` on the phone. */
async function cpuMsOf(person: Person): Promise<number> {
  return person.phone ? phoneCallCpuMs() : browserCpuMs(person.browser);
}

/** Video tiles on this page that show a playing video. */
async function tilesPlaying(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLVideoElement>(".meet-peer-tile video")].filter(
        (v) => !v.paused && v.readyState >= 2 && (v.srcObject as MediaStream | null)?.active,
      ).length,
  );
}

async function waitForLoad(): Promise<void> {
  while (MAX_LOAD > 0 && (os.loadavg()[0] ?? 0) >= MAX_LOAD) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

async function measureCall(
  launch: () => Promise<Browser>,
  people: number,
  carrier: Carrier,
): Promise<PhaseRow[]> {
  await setRelaySwitch(carrier === "rtp");
  const users = [OWNER, ...(await hintUsers(people - 1))];
  const group = `e2e-frames-measure-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, users);
  resetApiBudgetAfterSetup();
  const persons: Person[] = [];
  const rows: PhaseRow[] = [];
  const phoneIndex = PHONE === "speaker" ? 1 : PHONE === "viewer" ? users.length - 1 : -1;
  let phoneClock: { offsetMs: number; rttMs: number } | null = null;
  try {
    for (const [index, user] of users.entries()) {
      if (index === phoneIndex) {
        // The launched browser is only a handle for `connectOverCDP`.
        const handle = await launch();
        const phone = await connectPhone(handle).finally(() => handle.close().catch(() => {}));
        const tab = await openPhoneTab(phone, user, channelId, PHONE_BASE, async (context) => {
          await relayTreeInit(false)(context);
          await latencyInit(index === 1, CAMERA_FPS)(context);
          if (carrier === "rtp") await framesOffInit()(context);
          if (PHONE_PROFILE_S > 0) await context.addInitScript(renderDiagInit());
          await context.addInitScript((tiles) => {
            // Start each call without the encode-cost memory of an earlier run on this phone.
            for (const key of Object.keys(localStorage)) {
              if (key.startsWith("wgw.rtc.frames")) localStorage.removeItem(key);
            }
            if (tiles) localStorage.setItem("wgw.dev.meetVisibleTiles", tiles);
            else localStorage.removeItem("wgw.dev.meetVisibleTiles");
          }, PHONE_TILES);
        });
        await tab.page.bringToFront();
        persons.push({ browser: phone, tab, phone: true });
        continue;
      }
      const browser = await launch();
      const tab = await openCallTab(browser, user, channelId, {
        viewport: VIEWPORT,
        beforeOpen: async (context) => {
          await relayTreeInit(true)(context);
          await latencyInit(index === 1, CAMERA_FPS)(context);
          await decodeInit(carrier)(context);
          if (carrier === "rtp") await framesOffInit()(context);
        },
      });
      persons.push({ browser, tab });
    }
    const tabs = persons.map((p) => p.tab);
    for (const [index, tab] of tabs.entries()) {
      const name = index === 0 ? "Meet" : "Join";
      if (persons[index]?.phone) {
        await phoneCallButton(tab.page, name).catch(async (error: unknown) => {
          console.log(`phone join failed on ${tab.page.url()}`);
          await dumpPhone(tab.page, OUT);
          throw error;
        });
      } else await clickCallButton(tab, name);
    }
    // After the join: a reload while joining would drop the offset from the page.
    const phoneJoined = persons.find((p) => p.phone);
    if (phoneJoined) {
      phoneClock = await syncPhoneClock(phoneJoined.tab.page);
      console.log(`phone clock offset ${phoneClock.offsetMs} ms (rtt ${phoneClock.rttMs} ms)`);
    }
    const speaker = persons[1] as Person;
    const viewers = persons.filter((p) => p !== speaker);
    let camerasLeft = CAMERAS;
    for (const viewer of viewers) {
      if (viewer.phone) await phoneCameraOff(viewer.tab.page, OUT);
      else if (camerasLeft > 0) camerasLeft -= 1;
      else await cameraOff(viewer.tab.page);
    }
    for (const p of persons) if (!p.phone) await closeCallChat(p.tab.page);
    for (const viewer of viewers) {
      if (viewer.phone && viewer !== speaker) {
        // `WGW_MEET_PHONE_PIN=0` leaves the phone on its grid (small tiles, small rung).
        if (PHONE_PIN) await phonePin(viewer.tab.page, SPEAKER);
        continue;
      }
      await pinTile(viewer.tab.page, SPEAKER);
    }
    for (const viewer of viewers) {
      try {
        await expect
          .poll(() => tilePlays(viewer.tab.page, SPEAKER, "any"), {
            timeout: 120_000,
            message: `${viewer.tab.user} plays the speaker`,
          })
          .toBe(true);
      } catch (error) {
        if (viewer.phone) await dumpPhone(viewer.tab.page, OUT);
        // Debugging: keep the call up so the phone can be looked at over CDP.
        const holdS = Number(process.env.WGW_MEET_MEASURE_HOLD_S ?? 0);
        if (holdS > 0) {
          test.setTimeout(0);
          await viewer.tab.page.waitForTimeout(holdS * 1000);
        }
        throw error;
      }
    }
    await speaker.tab.page.waitForTimeout(SETTLE_MS);

    const ids = await Promise.all(
      persons.map(async (p) => (await treeState(p.tab.page))?.me ?? ""),
    );
    const byId = new Map(ids.map((id, index) => [id, persons[index] as Person]));
    const speakerId = ids[1] as string;
    const phases = carrier === "rtp" ? PHASES.filter((p) => p === "steady") : PHASES;
    let gateFallbacks = 0;

    for (const phase of phases) {
      const plan = await treeState(speaker.tab.page);
      const relayIds = Object.keys(plan?.relays ?? {});
      const relays = relayIds.map((id) => byId.get(id)).filter((p): p is Person => !!p);
      const childIds = Object.values(plan?.relays ?? {}).flat();
      let target: string | null = null;
      let slowChildPerson: Person | null = null;
      /** When the slowed child stepped down, and its page clock then. */
      let stepped: { step: "small" | "direct"; ms: number; pageAt: number } | null = null;
      /** The slowed child's shown and sent counts when its link was limited (#2727). */
      let slowCounts: { shown: number; sent: number; at: number } | null = null;
      /** When the slowed child left frames for direct video, if it did while limited. */
      let directMs: number | null = null;
      let slowRelay: Person | null = null;
      /** The slowed child twice a second while limited, until it leaves frames. */
      const slowTrace: SlowTraceRow[] = [];
      let pausedKids: Person[] = [];

      const phoneP = persons.find((p) => p.phone) ?? null;
      let quiet: PhoneRow["quiet"] = null;
      if (phoneP && PHONE_QUIET_MS > 0) {
        const watched = phoneP === speaker ? null : SPEAKER;
        const shown = async () =>
          watched ? (await tileSource(phoneP.tab.page, watched)).frames : 0;
        const allShown = () =>
          phoneP.tab.page.evaluate(() =>
            [...document.querySelectorAll<HTMLVideoElement>(".meet-peer-tile video")].reduce(
              (sum, v) => sum + v.getVideoPlaybackQuality().totalVideoFrames,
              0,
            ),
          );
        if (watched) await startPhoneFrameWatch(phoneP.tab.page, watched);
        const q0 = await pageNow(phoneP.tab.page);
        const a0 = await allShown();
        const c0 = phoneCallCpuMs();
        const t0 = phoneTotalCpu();
        const f0 = await shown();
        const at0 = Date.now();
        await phoneP.tab.page.waitForTimeout(PHONE_QUIET_MS);
        const f1 = await shown();
        const a1 = await allShown();
        const q1 = await pageNow(phoneP.tab.page);
        const seconds = (Date.now() - at0) / 1000;
        const t1 = phoneTotalCpu();
        quiet = {
          seconds: round(seconds),
          chromeCpuMsPerS: round((phoneCallCpuMs() - c0) / seconds),
          phoneBusyPct: round(((t1.busyMs - t0.busyMs) / Math.max(1, t1.allMs - t0.allMs)) * 100),
          fps: watched ? round((f1 - f0) / seconds) : null,
          allTilesFps: round((a1 - a0) / seconds),
          presented: watched ? await phoneFrameReport(phoneP.tab.page, q0, q1) : null,
          tiles: await tilesPlaying(phoneP.tab.page),
        };
      }
      // `WGW_MEET_PHONE_TREE_DIAG=1`: the phone speaker's tree inputs once a second for 10 s.
      if (phoneP && phoneP === speaker && process.env.WGW_MEET_PHONE_TREE_DIAG === "1") {
        for (let i = 0; i < 10; i += 1) {
          const diag = await phoneP.tab.page.evaluate(() => {
            const tree = (window as unknown as { __wgwRelayTree?: Record<string, unknown> })
              .__wgwRelayTree as
              | (Record<string, unknown> & {
                  budgetBps?: () => number | null;
                  state: () => { relays: Record<string, string[]>; frames: unknown };
                  frames?: { sendBitrate?: () => number };
                })
              | undefined;
            if (!tree) return null;
            return {
              budgetBps: tree.budgetBps?.call(tree) ?? null,
              framesBps: tree.frames?.sendBitrate?.call(tree.frames) ?? null,
              relays: tree.state().relays,
              sending: (tree.state().frames as { sending?: unknown } | null)?.sending ?? null,
              cores: navigator.hardwareConcurrency,
            };
          });
          console.log(`phone tree ${JSON.stringify(diag)}`);
          await phoneP.tab.page.waitForTimeout(1000);
        }
      }
      // `WGW_MEET_PHONE_PROFILE_S`: per-thread CPU and a DevTools trace of the phone (notes, not the PR).
      if (phoneP && PHONE_PROFILE_S > 0) {
        const { threads } = await phoneProfile(phoneP.tab.page, PHONE_PROFILE_S, OUT, phase);
        console.log(`phone threads ms/s ${JSON.stringify(threads)}`);
        const renders = await phoneRenderDiag(phoneP.tab.page, 10);
        fs.writeFileSync(path.join(OUT, `renders-${phase}.json`), JSON.stringify(renders, null, 2));
        console.log(`phone react commits/s ${renders?.commitsPerS ?? "–"}`);
      }
      const loadBefore = os.loadavg()[0] ?? 0;
      const batteryNow = battery();
      for (const viewer of viewers) await startLatencyProbe(viewer.tab.page, SPEAKER);
      for (const viewer of viewers) await startFreezeWatch(viewer.tab.page, SPEAKER);
      const from = await Promise.all(viewers.map((v) => pageNow(v.tab.page)));
      const bytesBefore = await Promise.all(persons.map((p) => tabBytes(p.tab.page)));
      const cpuBefore = await Promise.all(persons.map(cpuMsOf));
      const phonePerson = persons.find((p) => p.phone) ?? null;
      const phoneBefore = phonePerson ? phoneHealth() : null;
      const phoneTotalBefore = phonePerson ? phoneTotalCpu() : null;
      const startedAt = Date.now();

      if (phase === "loss") {
        await faults(speaker.tab.page, { loss: 0.1 });
      }
      if (phase === "slow") {
        // With the phone in the call, slow the phone's own link when it is a child.
        const phoneId = phoneP ? (ids[persons.indexOf(phoneP)] ?? null) : null;
        const entries = Object.entries(plan?.relays ?? {});
        const phoneEntry = phoneId ? entries.find(([, kids]) => kids.includes(phoneId)) : undefined;
        const [relayId, kids] = phoneEntry ?? entries[0] ?? [];
        const kid = phoneEntry ? phoneId : kids?.[0];
        const relay = relayId ? byId.get(relayId) : undefined;
        if (relay && kid) {
          target = kid;
          slowChildPerson = byId.get(kid) ?? null;
          slowRelay = relay;
          await faults(relay.tab.page, { rate: 250, peer: kid });
          if (slowChildPerson) slowCounts = await shownSent(slowChildPerson, speakerId);
        }
      }
      const windowMs = phase === "pause" ? PAUSE_WINDOW_MS : WINDOW_MS;
      if (phase === "pause") {
        const [relayId, kids] = Object.entries(plan?.relays ?? {})[0] ?? [];
        const relay = relayId ? byId.get(relayId) : undefined;
        if (relay) {
          target = relayId ?? null;
          pausedKids = (kids ?? []).map((id) => byId.get(id)).filter((p): p is Person => !!p);
          await speaker.tab.page.waitForTimeout(1_000);
          await faults(relay.tab.page, { cut: 2_000 });
        }
      }
      // The speaker's codec choice and key asks once a second: a gate step shows when it happened.
      const timeline: PhaseRow["speakerTimeline"] = [];
      const until = Date.now() + windowMs;
      while (Date.now() < until) {
        const state = await framesState(speaker.tab.page);
        const c = state?.sending.choice;
        timeline.push({
          s: Math.round((Date.now() - startedAt) / 100) / 10,
          choice: c ? `${c.carrier}${c.codec !== undefined ? ` ${c.codec} ${c.height}` : ""}` : "-",
          keyAsks: state?.sending.keyAsks.asks ?? 0,
          keysSent: state?.sending.keyAsks.sent ?? 0,
        });
        if (slowChildPerson && directMs === null) {
          const page = slowChildPerson.tab.page;
          const served = (await treeState(page))?.served[speakerId];
          const received = (await framesState(page))?.receiving[speakerId];
          const want = received?.want;
          slowTrace.push({
            s: Math.round((Date.now() - startedAt) / 100) / 10,
            want: want ?? null,
            rung: received?.rung ?? null,
            shown: received?.shown ?? null,
            sent: received?.sent ?? null,
            rx: received?.rx ?? null,
            sync: received?.lip?.sync ?? null,
            relayed: !!served,
            speakerSmall: state?.sending.small ?? null,
            ...(await relayView(slowRelay, target)),
          });
          const step = !served ? "direct" : want === "small" ? "small" : null;
          if (step && !stepped) {
            stepped = { step, ms: Date.now() - startedAt, pageAt: await pageNow(page) };
          }
          if (!served) directMs = Date.now() - startedAt;
        }
        // Twice a second while a slowed child is watched (#2761), else once.
        const pollMs = slowChildPerson && directMs === null ? 500 : 1_000;
        await speaker.tab.page.waitForTimeout(Math.max(0, Math.min(pollMs, until - Date.now())));
      }
      if (phase === "loss") {
        await faults(speaker.tab.page, { loss: 0 });
      }
      // The slowed child's page clock while its link is still limited: the end of `fpsAfterStep`.
      const slowEndAt = slowChildPerson ? await pageNow(slowChildPerson.tab.page) : null;
      const slowCountsEnd = slowChildPerson ? await shownSent(slowChildPerson, speakerId) : null;
      if (phase === "slow" && target) {
        if (slowRelay) await faults(slowRelay.tab.page, { rate: null, peer: target });
      }

      const seconds = (Date.now() - startedAt) / 1000;
      const cpuAfter = await Promise.all(persons.map(cpuMsOf));
      const phoneAfter = phonePerson ? phoneHealth() : null;
      const phoneTotalAfter = phonePerson ? phoneTotalCpu() : null;
      const bytesAfter = await Promise.all(persons.map((p) => tabBytes(p.tab.page)));
      const freezes = await Promise.all(
        viewers.map((v, index) => freezeReport(v.tab.page, from[index])),
      );
      const latency = await Promise.all(viewers.map((v) => stopLatencyProbe(v.tab.page)));
      const sources = await Promise.all(
        viewers.map(async (v) => (await tileSource(v.tab.page, SPEAKER)).source),
      );
      const frames = await Promise.all(viewers.map((v) => framesState(v.tab.page)));
      const speakerFrames = await framesState(speaker.tab.page);
      const speakerCarrier =
        speakerFrames?.sending.choice?.carrier ?? (carrier === "rtp" ? "rtp" : "?");
      if (carrier !== "rtp" && speakerCarrier === "rtp") gateFallbacks += 1;
      const loadAfter = os.loadavg()[0] ?? 0;

      const cpu = (p: Person) => {
        const i = persons.indexOf(p);
        return ((cpuAfter[i] as number) - (cpuBefore[i] as number)) / seconds;
      };
      const kbps = (p: Person, pick: (b: Bytes) => number) => {
        const i = persons.indexOf(p);
        return (
          ((pick(bytesAfter[i] as Bytes) - pick(bytesBefore[i] as Bytes)) * 8) / 1000 / seconds
        );
      };
      const out = (b: Bytes) => b.videoOut + b.framesOut;
      const inn = (b: Bytes) => b.videoIn + b.framesIn;
      const relaySet = new Set(relays);
      const plainViewers = viewers.filter((v) => !relaySet.has(v));
      const childSet = new Set(childIds);
      const hops: Hop[] = viewers.map((v, i) => {
        if (relaySet.has(v)) return "relay";
        const id = ids[persons.indexOf(v)] ?? "";
        return childSet.has(id) && sources[i] === "relayed" ? "child" : "direct";
      });
      const onHop = (hop: Hop) => viewers.filter((_, i) => hops[i] === hop);
      const lipsOn = (hop: Hop) =>
        frames
          .filter((_, i) => hops[i] === hop)
          .map((state) => state?.receiving[speakerId]?.lip?.sync?.lipSync ?? null)
          .filter((value): value is number => value !== null);
      const lipOf = (hop: Hop) => {
        const lips = lipsOn(hop);
        return {
          median: percentile(lips, 50),
          worst: lips.length ? round(Math.max(...lips.map((l) => Math.abs(l)))) : null,
          viewers: lips.length,
        };
      };
      const fpsAll = freezes.map((f) => f.fps).sort((a, b) => a - b);
      const reportOf = (p: Person): FreezeReport | undefined => freezes[viewers.indexOf(p)];
      const fallbacks = (await Promise.all(viewers.map((v) => relayFramesSent(v.tab.page))))
        .flat()
        .filter((frame) => frame.includes('"t":"relay-direct"'))
        .map((frame) => /"why":"(\w+)"/.exec(frame)?.[1] ?? "?");

      let slowChild: PhaseRow["slowChild"] = null;
      if (slowChildPerson) {
        const report = reportOf(slowChildPerson);
        const served = (await treeState(slowChildPerson.tab.page))?.served[speakerId];
        const afterStep = stepped
          ? await freezeReport(
              slowChildPerson.tab.page,
              stepped.pageAt + 1_000,
              slowEndAt ?? undefined,
            )
          : null;
        slowChild = {
          fps: round(report?.fps ?? 0),
          longestMs: report?.longestMs ?? 0,
          stillRelayed: !!served,
          step: stepped?.step ?? null,
          steppedMs: stepped?.ms ?? null,
          fpsAfterStep: afterStep ? round(afterStep.fps) : null,
          directMs,
          trace: slowTrace,
          ...shownSentRates(slowCounts, slowCountsEnd),
        };
      }
      let pausedChildren: PhaseRow["pausedChildren"] = null;
      if (pausedKids.length) {
        pausedChildren = {
          longestMs: pausedKids.map((kid) => reportOf(kid)?.longestMs ?? 0),
          direct: (
            await Promise.all(
              pausedKids.map(async (kid) => (await tileSource(kid.tab.page, SPEAKER)).source),
            )
          ).filter((source) => source === "direct").length,
        };
      }
      let phone: (PhoneRow & { afterSlow?: unknown }) | null = null;
      if (phonePerson && phoneBefore && phoneAfter && phoneTotalBefore && phoneTotalAfter) {
        const vi = viewers.indexOf(phonePerson);
        const isSpeaker = phonePerson === speaker;
        const own = isSpeaker ? speakerFrames : (frames[vi] ?? null);
        const got = own?.receiving[speakerId];
        const sending = own?.sending as
          (FramesState["sending"] & { encodeP90Ms?: number }) | undefined;
        const c = sending?.choice;
        phone = {
          role: isSpeaker ? "speaker" : "viewer",
          hop: isSpeaker ? "speaker" : (hops[vi] ?? "direct"),
          before: phoneBefore,
          after: phoneAfter,
          chromeCpuMsPerS: round(cpu(phonePerson)),
          phoneBusyPct: round(
            ((phoneTotalAfter.busyMs - phoneTotalBefore.busyMs) /
              Math.max(1, phoneTotalAfter.allMs - phoneTotalBefore.allMs)) *
              100,
          ),
          fps: isSpeaker ? null : round(freezes[vi]?.fps ?? 0),
          freezes: isSpeaker ? null : (freezes[vi]?.freezes ?? 0),
          longestMs: isSpeaker ? null : (freezes[vi]?.longestMs ?? 0),
          delay: isSpeaker ? null : delayOf(latency[vi] ? [latency[vi] as LatencySamples] : []),
          carrierLipSync: got?.lip?.sync?.lipSync ?? null,
          inKbps: round(kbps(phonePerson, inn)),
          outKbps: round(kbps(phonePerson, out)),
          encodeP90Ms: isSpeaker ? (sending?.encodeP90Ms ?? null) : null,
          choice:
            isSpeaker && c
              ? `${c.carrier} ${c.codec ?? ""} ${c.width ?? ""}x${c.height ?? ""}`
              : null,
          small: isSpeaker ? (sending?.small ?? null) : null,
          want: got?.want ?? null,
          rung: got?.rung ?? null,
          codec: got?.codec ?? null,
          tilesPlaying: await tilesPlaying(phonePerson.tab.page),
          presented: isSpeaker
            ? null
            : await phoneFrameReport(
                phonePerson.tab.page,
                from[vi] as number,
                await pageNow(phonePerson.tab.page),
              ),
          quiet,
          clock: phoneClock,
          links: await phoneLinks(phonePerson.tab.page),
          chromeInFront: phoneChromeInFront(),
        };
      }
      const choice = speakerFrames?.sending.choice;
      const row: PhaseRow = {
        people,
        carrier,
        phase,
        battery: batteryNow,
        loadBefore: round(loadBefore),
        loadAfter: round(loadAfter),
        relays: relayIds.length,
        children: childIds.length,
        codec:
          carrier === "rtp"
            ? "rtp"
            : choice?.codec === 1
              ? `VP9 ${choice.width}x${choice.height}`
              : choice?.codec === 0
                ? `VP8 ${choice.width}x${choice.height}`
                : String(choice?.carrier ?? "?"),
        speakerCarrier,
        speakerCpuMsPerS: round(cpu(speaker)),
        relayCpuMsPerS: round(mean(relays.map(cpu))),
        viewerCpuMsPerS: round(mean(plainViewers.map(cpu))),
        speakerOutKbps: round(kbps(speaker, out)),
        relayOutKbps: round(mean(relays.map((r) => kbps(r, out)))),
        directInKbps: round(mean(onHop("direct").map((v) => kbps(v, inn)))),
        relayInKbps: round(mean(onHop("relay").map((v) => kbps(v, inn)))),
        childInKbps: round(mean(onHop("child").map((v) => kbps(v, inn)))),
        delay: {
          direct: delayOf(latency.filter((_, i) => hops[i] === "direct")),
          relay: delayOf(latency.filter((_, i) => hops[i] === "relay")),
          child: delayOf(latency.filter((_, i) => hops[i] === "child")),
        },
        carrierLipSync: { direct: lipOf("direct"), relay: lipOf("relay"), child: lipOf("child") },
        fps: { min: round(fpsAll[0] ?? 0), median: round(percentile(fpsAll, 50) ?? 0) },
        freezes: freezes.reduce((sum, f) => sum + f.freezes, 0),
        longestMs: Math.max(0, ...freezes.map((f) => f.longestMs)),
        recoveryMedianMs: percentile(
          freezes.map((f) => f.recoveryMedianMs).filter((v): v is number => v !== null),
          50,
        ),
        fallbacks,
        speakerTimeline: timeline,
        target,
        slowChild,
        pausedChildren,
        phone,
      };
      console.log(JSON.stringify({ ...row, gateFallbacks }));
      rows.push(row);
      // After a slowed phone's link is free again: does it go back to the main rung (#2638)?
      if (phone && phase === "slow" && phoneP && slowChildPerson === phoneP && PHONE_AFTER_MS > 0) {
        const trace: Array<{
          s: number;
          want: string | null;
          rung: number | null;
          relayed: boolean;
        }> = [];
        const t0 = Date.now();
        while (Date.now() - t0 < PHONE_AFTER_MS) {
          const page = phoneP.tab.page;
          const got = (await framesState(page))?.receiving[speakerId];
          const served = (await treeState(page))?.served[speakerId];
          trace.push({
            s: Math.round((Date.now() - t0) / 100) / 10,
            want: got?.want ?? null,
            rung: got?.rung ?? null,
            relayed: !!served,
          });
          await page.waitForTimeout(2_000);
        }
        phone.afterSlow = trace;
        console.log(`phone after slow: ${JSON.stringify(trace)}`);
      }
      // Let the call settle between phases (fallen-back children come back after their hold).
      await speaker.tab.page.waitForTimeout(phase === "steady" ? 2_000 : 10_000);
    }
    // A screen share seen on the phone (#2639): is the text readable there?
    const phoneP = persons.find((p) => p.phone) ?? null;
    if (SHARE_MS > 0 && phoneP && phoneP !== speaker) {
      await fakeScreen(speaker.tab.page);
      await speaker.tab.page.getByRole("button", { name: "Share screen" }).click();
      await speaker.tab.page.getByRole("button", { name: "Stop sharing" }).waitFor();
      await speaker.tab.page.waitForTimeout(10_000);
      const page = phoneP.tab.page;
      const shareFrames = () =>
        page.evaluate((who) => {
          const tile = [...document.querySelectorAll(".meet-peer-tile")].find((node) =>
            node.querySelector(".meet-peer-tile__name")?.textContent?.includes(who),
          );
          const video = tile?.querySelector<HTMLVideoElement>(
            ".meet-peer-tile__media:not(.sr-only) video",
          );
          return video ? video.getVideoPlaybackQuality().totalVideoFrames : 0;
        }, SPEAKER);
      const c0 = phoneCallCpuMs();
      const f0 = await shareFrames();
      const at0 = Date.now();
      await page.waitForTimeout(SHARE_MS);
      const seconds = (Date.now() - at0) / 1000;
      const moving = {
        fps: round(((await shareFrames()) - f0) / seconds),
        callCpuMsPerS: round((phoneCallCpuMs() - c0) / seconds),
      };
      await screenMode(speaker.tab.page, "still");
      await page.waitForTimeout(4_000);
      const sending = (await framesState(speaker.tab.page))?.sending;
      const readPhone = await readableText(
        page,
        speaker.tab.page,
        SPEAKER,
        path.join(OUT, "share-phone.png"),
      ).catch((error: unknown) => ({ error: String(error) }));
      const desktop = viewers.find((v) => !v.phone) as Person;
      const readDesktop = await readableText(
        desktop.tab.page,
        speaker.tab.page,
        SPEAKER,
        path.join(OUT, "share-desktop.png"),
      ).catch((error: unknown) => ({ error: String(error) }));
      await dumpPhone(page, OUT);
      const share = {
        moving,
        phoneHop: (await treeState(page))?.served[ids[1] as string] ? "child" : "direct",
        speakerKind: (sending as { kind?: string } | undefined)?.kind ?? null,
        choice: sending?.choice ?? null,
        readPhone,
        readDesktop,
        health: phoneHealth(),
      };
      console.log(`phone share: ${JSON.stringify(share)}`);
      fs.writeFileSync(path.join(OUT, "share.json"), JSON.stringify(share, null, 2));
    }
    return rows;
  } finally {
    for (const person of persons) {
      // The phone's Chrome stays open: close only the call's tab.
      // Then drop the CDP session so its auto-attach, routes and init scripts
      // do not follow into the next call's page.
      if (person.phone) await closePhoneTab(person.tab.page);
      await person.browser.close().catch(() => {});
    }
    await setRelaySwitch(false);
    await deleteTeam(group);
  }
}

const ms = (value: number | null | undefined) =>
  value === null || value === undefined ? "–" : `${Math.round(value)}`;

function tables(rows: PhaseRow[]): string {
  const main = [
    "| people | carrier | phase | power | load | relays / children | codec | speaker CPU ms/s | relay CPU ms/s | viewer CPU ms/s | speaker up kbps | relay up kbps | in kbps direct / relay / child | fps min / median | freezes | longest gap ms | fallbacks |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.people} | ${r.carrier} | ${r.phase} | ${r.battery} | ${r.loadBefore}→${r.loadAfter} | ${r.relays} / ${r.children} | ${r.codec} | ${r.speakerCpuMsPerS} | ${r.relayCpuMsPerS || "–"} | ${r.viewerCpuMsPerS} | ${r.speakerOutKbps} | ${r.relayOutKbps || "–"} | ${r.directInKbps || "–"} / ${r.relayInKbps || "–"} / ${r.childInKbps || "–"} | ${r.fps.min} / ${r.fps.median} | ${r.freezes} | ${r.longestMs} | ${r.fallbacks.join(" ") || "0"} |`,
    ),
  ].join("\n");
  const delay = [
    "| people | carrier | phase | video | viewers | delay p50 ms | delay p95 ms | audio p50 ms | lip sync median ms | lip sync worst ms | carrier lip sync median / worst ms |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.flatMap((r) =>
      HOPS.flatMap((source) => {
        const d = r.delay[source];
        if (!d) return [];
        const lip = r.carrierLipSync[source];
        const carrierLip = lip.viewers ? `${ms(lip.median)} / ${ms(lip.worst)}` : "–";
        return [
          `| ${r.people} | ${r.carrier} | ${r.phase} | ${source} | ${d.viewers} | ${ms(d.p50)} | ${ms(d.p95)} | ${ms(d.audioP50)} | ${ms(d.lipSync)} | ${ms(d.lipSyncWorst)} | ${carrierLip} |`,
        ];
      }),
    ),
  ].join("\n");
  const phoneRows = rows.filter((r) => r.phone);
  const phoneTable = [
    "| people | carrier | phase | phone as | hop | quiet presented fps / freezes / call CPU / busy % | presented fps (sampler) | freezes (sampler) | longest ms (sampler) | delay p50 / p95 | rtt / audio jb ms | lip probe / carrier | in / out kbps | chrome CPU ms/s | phone busy % | encode p90 ms | choice | small | want / rung / codec | tiles | battery % | batt °C | AP °C | skin °C | thermal | max kHz |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...phoneRows.map((r) => {
      const p = r.phone as PhoneRow;
      const span = (a: number | null, b: number | null) => `${a ?? "?"}→${b ?? "?"}`;
      return `| ${r.people} | ${r.carrier} | ${r.phase} | ${p.role} | ${p.hop} | ${p.quiet ? `${p.quiet.presented?.fps ?? p.quiet.fps ?? "–"} / ${p.quiet.presented?.freezes ?? "–"} / ${p.quiet.chromeCpuMsPerS} / ${p.quiet.phoneBusyPct}` : "–"} | ${p.presented ? `${p.presented.fps} (${p.fps ?? "–"})` : (p.fps ?? "–")} | ${p.presented ? `${p.presented.freezes} (${p.freezes ?? "–"})` : (p.freezes ?? "–")} | ${p.presented ? `${p.presented.longestMs} (${p.longestMs ?? "–"})` : (p.longestMs ?? "–")} | ${p.delay ? `${ms(p.delay.p50)} / ${ms(p.delay.p95)}` : "–"} | ${ms(p.links.rttMs)} / ${ms(p.links.audioJitterBufferMs)} | ${p.delay ? ms(p.delay.lipSync) : "–"} / ${ms(p.carrierLipSync)} | ${p.inKbps} / ${p.outKbps} | ${p.chromeCpuMsPerS} | ${p.phoneBusyPct} | ${p.encodeP90Ms ?? "–"} | ${p.choice ?? "–"} | ${p.small ?? "–"} | ${p.want ?? "–"} / ${p.rung ?? "–"} / ${p.codec ?? "–"} | ${p.tilesPlaying} | ${span(p.before.level, p.after.level)} | ${span(p.before.batteryC, p.after.batteryC)} | ${span(p.before.apC, p.after.apC)} | ${span(p.before.skinC, p.after.skinC)} | ${span(p.before.thermal, p.after.thermal)} | ${p.after.maxFreqKHz.join("/")} |`;
    }),
  ].join("\n");
  const faultRows = rows.filter((r) => r.slowChild || r.pausedChildren);
  const faultTable = [
    "| people | carrier | phase | slowed child fps / longest gap ms / still relayed | sender fps / shown share while limited | slowed child stepped to / after s / fps after | paused relay's children longest gap ms | back on direct |",
    "|---|---|---|---|---|---|---|---|",
    ...faultRows.map((r) => {
      const slow = r.slowChild;
      const step = slow?.step
        ? `${slow.step} / ${round((slow.steppedMs ?? 0) / 1000)} / ${slow.fpsAfterStep ?? "–"}`
        : slow
          ? "none"
          : "–";
      return `| ${r.people} | ${r.carrier} | ${r.phase} | ${slow ? `${slow.fps} / ${slow.longestMs} / ${slow.stillRelayed ? "yes" : "no"}` : "–"} | ${slow ? `${slow.senderFps ?? "–"} / ${slow.shownShare ?? "–"}` : "–"} | ${step} | ${r.pausedChildren?.longestMs.join(" ") ?? "–"} | ${r.pausedChildren ? `${r.pausedChildren.direct} of ${r.pausedChildren.longestMs.length}` : "–"} |`;
    }),
  ].join("\n");
  return `${main}\n\n${delay}\n\n${faultTable}\n${phoneRows.length ? `\n${phoneTable}\n` : ""}`;
}

test("video frames vs the re-encode tree, 10 and 12 people", async ({ browser }) => {
  test.setTimeout(PEOPLE.length * CARRIERS.length * 900_000);
  const browserType = browser.browserType();
  const launch = () =>
    browserType.launch({
      args: [
        "--use-fake-ui-for-media-stream",
        `--use-fake-device-for-media-stream=fps=${CAMERA_FPS}`,
        "--autoplay-policy=no-user-gesture-required",
        // Silent runs: the latency probe reads the received audio track, not the speakers.
        "--mute-audio",
      ],
    });
  const rows: PhaseRow[] = [];
  fs.mkdirSync(OUT, { recursive: true });
  if (PHONE) fs.writeFileSync(path.join(OUT, "phone.json"), JSON.stringify(phoneFacts(), null, 2));
  for (const people of PEOPLE) {
    for (const carrier of CARRIERS) {
      await waitForLoad();
      const callRows = await measureCall(launch, people, carrier);
      rows.push(...callRows);
      fs.writeFileSync(path.join(OUT, "rows.json"), JSON.stringify(rows, null, 2));
      fs.writeFileSync(path.join(OUT, "table.md"), tables(rows));
    }
  }
  const table = tables(rows);
  console.log(table);
  test.info().annotations.push({ type: "tables", description: table });
});
