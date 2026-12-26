import fs from "node:fs";
import path from "node:path";
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserContext,
  type BrowserServer,
  type Page,
} from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import { hintUsers, openCallTab, startCall, teamChannel } from "./helpers/meet-video-stats";
import { deleteTeam } from "./helpers/meet-relay-tree";
import { processTree, signal, stallTargets } from "./helpers/network-stall";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";
import { HEAL_WAIT_MS } from "../src/lib/rtc/session/offer-gate";

/**
 * Calm reconnects (#2985). Team members in one audio call, every one in the same
 * browser, so they share one network and each pair has a presence link and a
 * Meet link.
 *
 * "stall": the browser's network service is paused (SIGSTOP) for 40 s, as a
 * stalled office Wi-Fi. No browser may offer while its signaling is down; when
 * it is back the links heal by themselves, so the time after the resume costs
 * almost no signaling posts and every link is back within seconds.
 *
 * "vanished": then one member's browser closes without leaving (a lid shut for
 * good). The others stop dialing it fast after the second failed dial, so they
 * send no more than v0.1.136 did while the server still lists it.
 *
 * Measured 2026-12-22 (production preview build, 8 people, 90 s watched after
 * each event, every /api/v1 request the browsers sent; main = 97d4cbd82; six
 * runs of this change in two sessions, three of main, interleaved; "live sync"
 * = room polls, room posts and relay asks, the rest is the calendar/mail event
 * poll, which this change does not touch):
 *
 *   cell                                   main          this change
 *   during the 40 s stall: offers queued   111           0
 *   90 s after the resume: all requests    854–968       529–618
 *     of which live sync                   534–540       279–378
 *     offers                               56–58         29–50 (one restart per pair still down)
 *   90 s after a browser vanished: all     737–756       359–499
 *     of which live sync                   529–546       157–289
 *
 * With 8 people in one browser every link fails during a 40 s stall and needs
 * one restart after the heal wait (links back after 7–8 s; main ~9 s). With 4
 * they survive and come back ~1.1 s after the resume with no offer (main 3.8 s).
 * A 0.8 s heal wait for links that went `failed` was tried and rejected: links
 * back after 11–12 s, Meet offers 49–67 instead of 11–22.
 *
 * It runs in the live tier with 4 people and no watch time. The counting run:
 *
 *   WGW_CALM_PEOPLE=8 WGW_CALM_WATCH_S=90 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/calm-reconnect.spec.ts
 *
 * `WGW_CALM_STALL_S` (default 40) the stall, `WGW_CALM_OUT` the JSON result with
 * the phase marks (for an access-log count) and the posts each browser sent,
 * `WGW_CALM_LOGS` a folder for each tab's `[rtc]` console log,
 * `WGW_CALM_BASELINE=1` records an older build without asserting.
 * `WGW_CALM_MAIN` the result file of a `WGW_CALM_BASELINE=1` run on the build to compare
 * against, recorded in the same session with the same people, stall and watch: the
 * 8-person counting ceilings are then that build's numbers plus a noise margin, instead
 * of fixed (#2980). Since #2985 is on main, a current-main baseline guards against a
 * regression; the header table's main column is the build before it (97d4cbd82, v0.1.137).
 */

const PEOPLE = Number(process.env.WGW_CALM_PEOPLE ?? 4);
const STALL_MS = Number(process.env.WGW_CALM_STALL_S ?? 40) * 1000;
/** How long the vanished phase waits for a survivor's give-up: before the 60 s roster drop. */
const GIVE_UP_WAIT_MS = 55_000;
const WATCH_MS = Number(process.env.WGW_CALM_WATCH_S ?? 0) * 1000;
const BASELINE = process.env.WGW_CALM_BASELINE === "1";
const MAIN_RESULT = process.env.WGW_CALM_MAIN;
const OUT = process.env.WGW_CALM_OUT ?? path.join("test-results", "calm-reconnect.json");
const LOGS = process.env.WGW_CALM_LOGS;
const MEDIA_ARGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];
const VIEWPORT = { width: 1280, height: 800 };

type CountedPhase = { offers: number; liveSync: number };

/** The `WGW_CALM_MAIN` result, checked when the test starts rather than after the run. */
function mainResult(): { recover: CountedPhase; vanished: CountedPhase } | null {
  if (!MAIN_RESULT) return null;
  const main = JSON.parse(fs.readFileSync(MAIN_RESULT, "utf8")) as {
    people?: number;
    stallS?: number;
    watchS?: number;
    recover?: CountedPhase;
    vanished?: CountedPhase;
  };
  // Older builds of this spec (main before this change) do not record `watchS`:
  // it is compared only when present.
  const watchDiffers = main.watchS !== undefined && main.watchS !== WATCH_MS / 1000;
  if (main.people !== PEOPLE || main.stallS !== STALL_MS / 1000 || watchDiffers) {
    throw new Error(
      `WGW_CALM_MAIN was recorded with ${main.people} people, a ${main.stallS} s stall and ` +
        `${main.watchS ?? "?"} s watch; this run has ${PEOPLE}, ${STALL_MS / 1000} s and ${WATCH_MS / 1000} s`,
    );
  }
  const counted = (phase: CountedPhase | undefined) =>
    phase !== undefined && Number.isFinite(phase.offers) && Number.isFinite(phase.liveSync);
  if (!counted(main.recover) || !counted(main.vanished)) {
    throw new Error(
      "WGW_CALM_MAIN has no counted recover or vanished phase: that run stopped early",
    );
  }
  return { recover: main.recover!, vanished: main.vanished! };
}

/** Run-to-run noise on one build: live sync 406–443 and offers 56–60 (#2985 follow-up). */
const NOISE = 1.1;

/**
 * Ceilings for the offers after the resume and the 8-person counting run. With a
 * baseline (`WGW_CALM_MAIN`): that build's numbers plus the noise margin. Without one,
 * fixed ceilings wide enough for the noise: 450 live sync after the stall, and
 * pairs × 2.5 offers at 8 people (main before #2985 sent 56–58, so the guard against
 * queued offers is `stall.offers === 0` there).
 */
function countingCeilings(
  pairs: number,
  main: { recover: CountedPhase; vanished: CountedPhase } | null,
) {
  if (main) {
    return {
      offers: Math.max(pairs * 2, Math.ceil(main.recover.offers * NOISE)),
      recoverLiveSync: Math.ceil(main.recover.liveSync * NOISE),
      vanishedLiveSync: Math.ceil(main.vanished.liveSync * NOISE),
    };
  }
  return {
    offers: PEOPLE >= 8 ? Math.ceil(pairs * 2.5) : pairs * 2,
    recoverLiveSync: 450,
    vanishedLiveSync: 340,
  };
}

test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

type Tab = { user: string; page: Page; context: BrowserContext };
/** One API request a member's browser made. */
type Hit = {
  at: number;
  user: string;
  method: string;
  route: string;
  channel: string;
  type: string;
};
type Phase = { name: string; start: number; end: number; note?: string };

const groups: string[] = [];
test.afterEach(async () => {
  for (const group of groups.splice(0)) await deleteTeam(group);
});

function channelOf(url: string): string {
  const room = decodeURIComponent(new URL(url).pathname.split("/rooms/")[1]?.split("/")[0] ?? "");
  if (room.startsWith("p_")) return "presence";
  if (room.startsWith("f_")) return "collab";
  return room ? "meet" : "";
}

function routeOf(url: string): string {
  return new URL(url).pathname
    .replace(/\/rooms\/[^/]+/, "/rooms/{id}")
    .replace(/\/jmap\/events\/.*/, "/jmap/events/…")
    .replace(/\/[0-9a-f-]{20,}/g, "/{id}");
}

function watch(context: BrowserContext, user: string, hits: Hit[]): void {
  context.on("request", (request) => {
    const url = request.url();
    if (!url.includes("/api/v1/")) return;
    let type = "";
    if (request.method() === "POST" && /\/rooms\/[^/]+\/events$/.test(new URL(url).pathname)) {
      try {
        type = String((JSON.parse(request.postData() ?? "{}") as { type?: string }).type ?? "");
      } catch {
        type = "?";
      }
    }
    hits.push({
      at: Date.now(),
      user,
      method: request.method(),
      route: routeOf(url),
      channel: channelOf(url),
      type,
    });
  });
}

function keepRtcLog(page: Page, user: string): void {
  if (!LOGS) return;
  fs.mkdirSync(LOGS, { recursive: true });
  const file = path.join(LOGS, `${user}.log`);
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("[rtc]")) fs.appendFileSync(file, `${Date.now()} ${text}\n`);
  });
}

/** Init script: open data channels per label (`presence`, `meet`). */
function tapChannels(): void {
  const open: Record<string, Set<RTCDataChannel>> = {};
  (window as unknown as { __calmOpen: typeof open }).__calmOpen = open;
  const wire = (channel: RTCDataChannel) => {
    const set = (open[channel.label] ??= new Set());
    if (channel.readyState === "open") set.add(channel);
    channel.addEventListener("open", () => set.add(channel));
    channel.addEventListener("close", () => set.delete(channel));
  };
  const Native = window.RTCPeerConnection;
  const create = Native.prototype.createDataChannel;
  Native.prototype.createDataChannel = function (...args) {
    const channel = create.apply(this, args);
    wire(channel);
    return channel;
  };
  const Tapped = function (this: unknown, ...args: ConstructorParameters<typeof Native>) {
    const connection = new Native(...args);
    connection.addEventListener("datachannel", (event) => wire(event.channel));
    return connection;
  } as unknown as typeof RTCPeerConnection;
  Tapped.prototype = Native.prototype;
  Object.setPrototypeOf(Tapped, Native);
  window.RTCPeerConnection = Tapped;
}

/** Connected Meet links (connections with media transceivers) and open presence channels. */
async function links(page: Page): Promise<{ meet: number; presence: number }> {
  return page.evaluate(() => {
    const all = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const meet = all.filter(
      (pc) => pc.connectionState === "connected" && pc.getTransceivers().length > 0,
    ).length;
    const open = (window as unknown as { __calmOpen?: Record<string, Set<RTCDataChannel>> })
      .__calmOpen;
    return { meet, presence: open?.presence?.size ?? 0 };
  });
}

async function allUp(tabs: readonly Tab[]): Promise<boolean> {
  const per = await Promise.all(tabs.map((tab) => links(tab.page)));
  return per.every((count) => count.meet >= tabs.length - 1 && count.presence >= tabs.length - 1);
}

async function anyDown(tabs: readonly Tab[]): Promise<boolean> {
  const per = await Promise.all(tabs.map((tab) => links(tab.page)));
  return per.some((count) => count.meet < tabs.length - 1);
}

/** Polls every 250 ms until every link is up; the time it took, or null. */
async function waitAllUp(tabs: readonly Tab[], timeout: number): Promise<number | null> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await allUp(tabs)) return Date.now() - start;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

function count(hits: readonly Hit[], from: number, to: number) {
  const inPhase = hits.filter((hit) => hit.at >= from && hit.at < to);
  const posts = inPhase.filter((hit) => hit.type !== "");
  const by = (list: readonly Hit[], key: (hit: Hit) => string) =>
    Object.fromEntries(
      Object.entries(
        list.reduce<Record<string, number>>((acc, hit) => {
          acc[key(hit)] = (acc[key(hit)] ?? 0) + 1;
          return acc;
        }, {}),
      ).sort((a, b) => b[1] - a[1]),
    );
  return {
    requests: inPhase.length,
    signalingPosts: posts.length,
    offers: posts.filter((hit) => hit.type === "offer").length,
    /** Room polls, room posts and relay asks: what live sync sends. */
    liveSync: inPhase.filter((hit) => hit.route.includes("/rooms/")).length,
    roomPolls: inPhase.filter((hit) => hit.method === "GET" && hit.route.endsWith("/events"))
      .length,
    posts: by(posts, (hit) => `${hit.channel}:${hit.type}`),
    routes: by(inPhase, (hit) => `${hit.method} ${hit.route}`),
  };
}

test(`calm reconnects: ${PEOPLE} people, a 40 s stall, then a vanished browser (#2985)`, async () => {
  test.setTimeout(STALL_MS + 2 * WATCH_MS + 8 * 60_000);
  const main = mainResult();
  const users = [OWNER, ...(await hintUsers(PEOPLE - 1))];
  const group = `e2e-calm-${Date.now().toString(36)}`;
  groups.push(group);
  const channelId = await teamChannel(group, users);
  const server: BrowserServer = await chromium.launchServer({ args: MEDIA_ARGS });
  const browser: Browser = await chromium.connect(server.wsEndpoint());
  const hits: Hit[] = [];
  const phases: Phase[] = [];
  const result: Record<string, unknown> = {
    people: PEOPLE,
    stallS: STALL_MS / 1000,
    watchS: WATCH_MS / 1000,
    phases,
  };
  const mark = (name: string, start: number, note?: string) => {
    const phase = { name, start, end: Date.now(), note };
    phases.push(phase);
    result[name] = count(hits, phase.start, phase.end);
  };
  const tabs: Tab[] = [];
  try {
    let t = Date.now();
    for (const user of users) {
      const tab = await openCallTab(browser, user, channelId, {
        viewport: VIEWPORT,
        beforeOpen: async (context) => {
          // The debug log is on in every run: the vanished phase reads `peer-given-up`
          // from it. `keepRtcLog` decides on its own whether to write files.
          await setRtcTestOverrides(context, { debug: true, forceRelay: false });
          await context.addInitScript(tapChannels);
          watch(context, user, hits);
        },
      });
      keepRtcLog(tab.page, user);
      tabs.push(tab);
    }
    await startCall(tabs);
    expect(await waitAllUp(tabs, 180_000), "every link is up after the join").not.toBeNull();
    mark("open", t);

    t = Date.now();
    await tabs[0]!.page.waitForTimeout(Math.max(10_000, WATCH_MS / 3));
    mark("steady", t);

    // Everyone's network stalls (one browser), then comes back.
    const pids = stallTargets(server.process().pid ?? 0);
    t = Date.now();
    signal(pids, "SIGSTOP");
    let dropped = false;
    while (Date.now() - t < STALL_MS) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      if (!dropped && (await anyDown(tabs))) dropped = true;
    }
    signal(pids, "SIGCONT");
    mark("stall", t);
    t = Date.now();
    const backMs = await waitAllUp(tabs, 120_000);
    result.backAfterStallMs = backMs;
    await tabs[0]!.page.waitForTimeout(Math.max(10_000, t + WATCH_MS - Date.now()));
    const stillUp = await allUp(tabs);
    mark("recover", t, `links back after ${backMs} ms`);

    // The last member's browser goes away without leaving.
    t = Date.now();
    // A survivor gives up dialling it after its second failed dial, well before
    // the server drops the silent member from the roster at 60 s.
    const gone = tabs.pop()!;
    const givenUp = { count: 0, afterMs: null as number | null };
    for (const tab of tabs) {
      tab.page.on("console", (message) => {
        if (!message.text().includes("][peer-given-up]")) return;
        givenUp.count += 1;
        givenUp.afterMs ??= Date.now() - t;
      });
    }
    await gone.context.close();
    while (givenUp.count === 0 && Date.now() - t < GIVE_UP_WAIT_MS) {
      await tabs[0]!.page.waitForTimeout(500);
    }
    result.givenUp = givenUp;
    await tabs[0]!.page.waitForTimeout(Math.max(0, t + Math.max(20_000, WATCH_MS) - Date.now()));
    const survivorsUp = await allUp(tabs);
    mark("vanished", t);

    if (BASELINE) return;
    type Counted = ReturnType<typeof count>;
    const stall = result.stall as Counted;
    const recover = result.recover as Counted;
    const vanished = result.vanished as Counted;
    expect(dropped, "the links went down during the stall").toBe(true);
    expect(stall.offers, "no offer while signaling is down").toBe(0);
    expect(backMs, "every link is back after the stall").not.toBeNull();
    expect(stillUp, "the links stay up after the stall").toBe(true);
    // Healed links need no new offer. A link still down after the heal wait gets
    // one restart: about one offer per pair in each mesh (presence and Meet).
    // Main queued about three per pair during the stall and sent them on resume.
    const pairs = (PEOPLE * (PEOPLE - 1)) / 2;
    const ceilings = countingCeilings(pairs, main);
    expect(recover.offers, "offers after the resume").toBeLessThanOrEqual(ceilings.offers);
    // Links that survived come back by themselves, before the heal wait is over.
    if (recover.offers === 0) {
      expect(backMs!, "surviving links back before any offer").toBeLessThan(HEAL_WAIT_MS);
    }
    // The counting run guards the table above (main: 534–540 and 529–546).
    if (PEOPLE >= 8 && WATCH_MS >= 90_000) {
      expect(recover.liveSync, "live sync, 90 s after the resume").toBeLessThanOrEqual(
        ceilings.recoverLiveSync,
      );
      expect(vanished.liveSync, "live sync, 90 s after a browser vanished").toBeLessThanOrEqual(
        ceilings.vanishedLiveSync,
      );
    }
    expect(givenUp.count, "a survivor gave up dialling the vanished browser fast").toBeGreaterThan(
      0,
    );
    expect(survivorsUp, "the others stay linked after one vanished").toBe(true);
  } finally {
    signal(processTree(server.process().pid ?? 0), "SIGCONT");
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
    for (const tab of tabs) await tab.context.close().catch(() => {});
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
});
