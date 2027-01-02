import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page, type Request } from "./helpers/live-test";
import { api, chatMessageId, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import { admitFirstKnocker, meetLobby, openGuest } from "./helpers/meet-guest-chat";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";
import { TrafficMeter } from "./helpers/traffic-meter";
import {
  adminAddTeamMember,
  adminCreateTeam,
  adminCreateUser,
  adminRemoveTeamMember,
  ensureAdmin,
} from "./helpers/admin-jmap";
import { setTeamAdmin } from "./helpers/teams-jmap";

/**
 * Manual measurement for #2804, skipped unless `WGW_MEET_MEASURE=1`: how long
 * after a join video flows between every pair of people in a Meet call, and
 * which wait takes that time (offer route, presence-link answer wait, PHP
 * fallback, relay ask, ICE, first frame).
 *
 * People join a few seconds apart with the fake camera. Per person it records
 * the rtc debug log (`[rtc][meet]…` console lines), its PHP signal posts, and
 * the first frame each remote tile shows. Works against older builds too: it
 * reads only the debug log, the DOM and the network.
 *
 * Cases (`WGW_MCT_CASE`):
 * - `team`: Team members in a Team channel, every pair holds a presence link.
 * - `guest`: Team members plus one guest (last to join) in a meeting room.
 * - `nolink`: like `team`, but the last person's presence links close as soon as
 *   they open (that person signals over PHP only).
 * - `droplink`: like `team`, but the last person's presence links drop every
 *   outgoing call signal (a link that is up but slow or stuck).
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_NO_SERVER=1 WGW_MCT_CASE=team WGW_MCT_PEOPLE=2,4,6 \
 *   WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> WGW_E2E_API_URL=http://127.0.0.1:<api port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-connect-time-measure.spec.ts
 *
 * Optional: `WGW_MCT_RUNS` (default 1), `WGW_MCT_GAP_S` (default 3), `WGW_MCT_LABEL`
 * (the build, in file names), `WGW_MCT_OUT` (default `test-results/meet-connect-time`).
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const CASE = (process.env.WGW_MCT_CASE ?? "team") as "team" | "guest" | "nolink" | "droplink";
const SIZES = (process.env.WGW_MCT_PEOPLE ?? "2,4,6")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => value >= 2);
const RUNS = Number(process.env.WGW_MCT_RUNS ?? 1);
const GAP_MS = Number(process.env.WGW_MCT_GAP_S ?? 3) * 1000;
const LABEL = process.env.WGW_MCT_LABEL ?? "build";
const OUT = process.env.WGW_MCT_OUT ?? path.join("test-results", "meet-connect-time");
/** After the last join, give every pair this long to show video. */
const SETTLE_MS = 60_000;
const MINUTE_MS = 60_000;
const TEAM = "e2e-connect-time";
const SIGNAL_TYPES = new Set(["offer", "answer", "ice", "relay"]);
/**
 * Other suite traffic of the governor's background class per minute (what Mail,
 * Calendar or Drive polls add in a real browser), as a background-marked inbox
 * read (`Notification/query` over JMAP) from each member's page. 0 = none.
 */
const BUSY_PER_MIN = Number(process.env.WGW_MCT_BUSY_PER_MIN ?? 0);
/** At least this many Team channels exist before a run: Meet pulls each one's history on open. */
const SEED_CHANNELS = Number(process.env.WGW_MCT_SEED_CHANNELS ?? 0);
const OPENED_MESSAGE = "mct opened channel message";

if (MEASURE) process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

type LogLine = { t: number; peer: string; event: string; d: Record<string, unknown> };
type Post = { t: number; type: string; to: string | null };

type Person = {
  name: string;
  user: string | null;
  guest: boolean;
  context: BrowserContext;
  page: Page;
  meter: TrafficMeter;
  posts: Post[];
  /** Call-room poll GETs: when the page asked, when the service worker fetched. */
  pollAsked: Map<string, number>;
  holds: { t: number; holdMs: number }[];
  joinedAt: number;
  /** Every API request: when the page asked, when the worker sent it, when it answered. */
  api: ApiHit[];
  openedAt: number;
  /** How long the Meet or Join button took to show after the page was ready to join. */
  buttonWaitMs: number | null;
  errors: { t: number; text: string }[];
  /** From opening the page until the opened channel's message is on screen. */
  messageShownMs: number | null;
};

type ApiHit = {
  method: string;
  path: string;
  marker: string | null;
  asked: number;
  sent: number | null;
  done: number | null;
};

type MctWindow = Window & {
  __mctLog: LogLine[];
  __mctFirst: Record<string, number>;
  __mctDropped: number;
  __mctLanes: { t: number; signal: string }[];
  __mctView: { t: number; view: string }[];
  __presenceOpen: Set<RTCDataChannel>;
};

for (const people of SIZES) {
  for (let run = 1; run <= RUNS; run += 1) {
    test(`${CASE}: ${people} people, run ${run}`, async ({ browser }) => {
      test.setTimeout(10 * 60_000);
      const members = await mctUsers(6);
      await seedChannels(members[0]!);
      const guest = CASE === "guest";
      const memberCount = guest ? people - 1 : people;
      const odd = CASE === "nolink" || CASE === "droplink" ? people - 1 : -1;
      const opened: Person[] = [];
      try {
        let goto: (person: Person) => Promise<void>;
        let room = "";
        if (guest) {
          room = await meetingRoom();
          goto = async (person) => {
            // A signed-in member may auto-join from the meeting URL: then the join is now.
            person.joinedAt = Date.now();
            person.meter.start();
            await person.page.goto(`/meet/meetings/${room}`);
          };
        } else {
          const channelId = await teamChannel(`Connect ${people} ${Date.now().toString(36)}`);
          // A message in the opened channel: the view timeline shows when its history is on screen.
          const said = await api(members[0]!, "POST", `/chat/channels/${channelId}/messages`, {
            id: chatMessageId(),
            body: OPENED_MESSAGE,
          });
          if (said.status !== 201 && said.status !== 200) {
            throw new Error(`Post message ${said.status}: ${JSON.stringify(said.json)}`);
          }
          goto = async (person) => {
            await person.page.goto(`/meet/channels/${channelId}`);
          };
        }
        for (let index = 0; index < memberCount; index += 1) {
          const person = await openMember(browser, members[index]!, index === odd ? CASE : null);
          opened.push(person);
          await goto(person);
          await person.page.waitForTimeout(1_000);
        }
        // Every member holds a presence link to every other member before anyone joins
        // (the odd one out in `nolink` holds none).
        for (const [index, person] of opened.entries()) {
          const want = CASE === "nolink" ? (index === odd ? 0 : memberCount - 2) : memberCount - 1;
          await expect
            .poll(() => presenceOpenCount(person.page), {
              message: `${person.name} presence links`,
              timeout: 180_000,
            })
            .toBeGreaterThanOrEqual(want);
        }

        for (const [index, person] of opened.entries()) {
          await joinCall(person, index === 0, guest ? opened[0]!.page : null);
          await person.page.waitForTimeout(GAP_MS);
        }
        if (guest) {
          const visitor = await openGuestPerson(browser);
          opened.push(visitor);
          await visitor.page.goto(`/meet/meetings/${room}`);
          await visitor.page.getByLabel("Your name").fill(visitor.name);
          visitor.meter.start();
          visitor.joinedAt = Date.now();
          await visitor.page.getByRole("button", { name: "Knock to join" }).click();
          await expect(meetLobby(opened[0]!.page)).toBeVisible({ timeout: 30_000 });
          await admitFirstKnocker(opened[0]!.page);
          await expect(visitor.page.getByRole("button", { name: "Leave" }).first()).toBeVisible({
            timeout: 30_000,
          });
        }

        // Until every person shows a frame from every other, or the settle time is over.
        const names = opened.map((person) => person.name);
        const lastJoin = Math.max(...opened.map((person) => person.joinedAt));
        while (Date.now() < lastJoin + SETTLE_MS) {
          const firsts = await Promise.all(opened.map((person) => firstFrames(person.page)));
          const done = opened.every((person, index) =>
            names.every((name) => name === person.name || firsts[index]![name] !== undefined),
          );
          if (done) break;
          await opened[0]!.page.waitForTimeout(500);
        }
        // Let late relay asks and re-dials land in the log too.
        await opened[0]!.page.waitForTimeout(3_000);
        for (const person of opened) {
          const view = await person.page
            .evaluate(() => (window as unknown as MctWindow).__mctView)
            .catch(() => []);
          const shown = view.find((row) => row.view.includes("message"));
          person.messageShownMs = shown ? shown.t - person.openedAt : null;
        }
        await report(people, run, opened);
      } finally {
        for (const person of opened) {
          await person.page
            .getByRole("button", { name: "Leave" })
            .first()
            .click({ timeout: 3_000 })
            .catch(() => {});
        }
        for (const person of opened) await person.context.close().catch(() => {});
      }
    });
  }
}

// ---- people --------------------------------------------------------------------------------

async function openMember(
  browser: Parameters<typeof openUser>[0],
  user: string,
  oddCase: string | null,
): Promise<Person> {
  const context = await openUser(browser, user, { viewport: { width: 1280, height: 800 } });
  return instrument(context, displayName(user), user, false, oddCase);
}

async function openGuestPerson(browser: Parameters<typeof openUser>[0]): Promise<Person> {
  const { context } = await openGuest(browser);
  // openGuest opened a page already; a fresh one keeps the init scripts in order.
  for (const page of context.pages()) await page.close();
  return instrument(context, "Visitor Ada", null, true, null);
}

async function instrument(
  context: BrowserContext,
  name: string,
  user: string | null,
  guest: boolean,
  oddCase: string | null,
): Promise<Person> {
  await context.grantPermissions(["camera", "microphone"]);
  await setRtcTestOverrides(context, { debug: true, forceRelay: false });
  await context.addInitScript(tapPage, { oddCase, busyPerMin: guest ? 0 : BUSY_PER_MIN });
  const meter = new TrafficMeter(context);
  const page = await context.newPage();
  meter.name(page, name);
  const person: Person = {
    name,
    user,
    guest,
    context,
    page,
    meter,
    posts: [],
    pollAsked: new Map(),
    holds: [],
    joinedAt: 0,
    api: [],
    openedAt: Date.now(),
    buttonWaitMs: null,
    errors: [],
    messageShownMs: null,
  };
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      person.errors.push({ t: Date.now() - person.openedAt, text: message.text().slice(0, 300) });
    }
  });
  page.on("pageerror", (error) => {
    person.errors.push({ t: Date.now() - person.openedAt, text: `pageerror ${error.message}` });
  });
  context.on("request", (request: Request) => {
    notePost(person, request);
    notePoll(person, request);
    noteApi(person, request);
  });
  context.on("requestfinished", (request: Request) => noteApiDone(person, request));
  context.on("requestfailed", (request: Request) => noteApiDone(person, request));
  return person;
}

/**
 * How long each call-room poll waited in the service worker (the request governor):
 * from the page's request to the worker's own fetch of the same URL.
 */
function notePoll(person: Person, request: Request): void {
  if (request.method() !== "GET") return;
  const url = request.url();
  const room = /\/api\/v1\/rooms\/([^/]+)\/events/.exec(url)?.[1];
  if (!room || room.startsWith("p_") || !person.joinedAt) return;
  if (!request.serviceWorker()) {
    person.pollAsked.set(url, Date.now());
    return;
  }
  const asked = person.pollAsked.get(url);
  if (asked === undefined) return;
  person.pollAsked.delete(url);
  person.holds.push({ t: asked - person.joinedAt, holdMs: Date.now() - asked });
}

/**
 * Every API request through the service worker: the page's ask, the worker's own fetch
 * (the governor's hold is the gap) and the answer. Matched by method and URL, oldest first.
 */
function noteApi(person: Person, request: Request): void {
  const url = new URL(request.url());
  if (!url.pathname.startsWith("/api/")) return;
  const method = request.method();
  if (!request.serviceWorker()) {
    person.api.push({
      method,
      path: url.pathname + url.search,
      marker: request.headers()["x-wgw-traffic"] ?? null,
      asked: Date.now(),
      sent: null,
      done: null,
    });
    return;
  }
  const hit = person.api.find(
    (row) => row.sent === null && row.method === method && row.path === url.pathname + url.search,
  );
  if (hit) hit.sent = Date.now();
}

function noteApiDone(person: Person, request: Request): void {
  if (request.serviceWorker()) return;
  const url = new URL(request.url());
  if (!url.pathname.startsWith("/api/")) return;
  const hit = person.api.find(
    (row) =>
      row.done === null &&
      row.method === request.method() &&
      row.path === url.pathname + url.search,
  );
  if (hit) hit.done = Date.now();
}

/** API requests still waiting (in the governor or on the server) at `now`, oldest first. */
function pendingApi(person: Person, now = Date.now()) {
  return person.api
    .filter((row) => row.done === null)
    .map((row) => ({
      method: row.method,
      path: row.path,
      marker: row.marker,
      ageMs: now - row.asked,
      heldMs: (row.sent ?? now) - row.asked,
      inGovernor: row.sent === null,
    }));
}

/** Offer, answer, ICE and relay posts this browser sends to a call room (PHP). */
function notePost(person: Person, request: Request): void {
  const room = /\/api\/v1\/rooms\/([^/]+)\/(events|relay)/.exec(request.url());
  if (request.method() !== "POST" || !room || room[1]!.startsWith("p_")) return;
  if (room[2] === "relay") {
    person.posts.push({ t: Date.now(), type: "relay", to: null });
    return;
  }
  try {
    const body = JSON.parse(request.postData() ?? "{}") as { type?: string; to?: string };
    if (body.type && SIGNAL_TYPES.has(body.type)) {
      person.posts.push({ t: Date.now(), type: body.type, to: body.to ?? null });
    }
  } catch {
    // Not JSON: not a signal.
  }
}

async function joinCall(person: Person, first: boolean, host: Page | null): Promise<void> {
  const { page } = person;
  const leave = page.getByRole("button", { name: "Leave" }).first();
  if (person.joinedAt && (await leave.isVisible())) return;
  // A member who is not on the meeting knocks from its link: the host lets them in.
  const knocking = page.getByRole("button", { name: "Cancel request" });
  if (host && !first && (await knocking.isVisible())) {
    await expect(meetLobby(host)).toBeVisible({ timeout: 30_000 });
    await admitFirstKnocker(host);
    await expect(leave).toBeVisible({ timeout: 30_000 });
    return;
  }
  const button = page
    .getByRole("button", { name: first ? "Meet" : "Join", exact: true })
    .filter({ visible: true })
    .first();
  const waitFrom = Date.now();
  try {
    await button.waitFor({ timeout: 60_000 });
  } catch (error) {
    await dumpStuck(person, first ? "Meet" : "Join");
    throw error;
  }
  person.buttonWaitMs = Date.now() - waitFrom;
  person.meter.start();
  person.joinedAt = Date.now();
  await button.click();
  await expect(page.getByRole("button", { name: "Leave" }).first()).toBeVisible({
    timeout: 30_000,
  });
}

/** The page and its open API requests when a join button never showed. */
async function dumpStuck(person: Person, button: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const base = path.join(OUT, `${LABEL}-${CASE}-stuck-${person.name.replace(/\W+/g, "_")}`);
  await person.page.screenshot({ path: `${base}.png` }).catch(() => {});
  const aria = await person.page
    .locator("body")
    .ariaSnapshot()
    .catch(() => "");
  const now = Date.now();
  fs.writeFileSync(
    `${base}.json`,
    JSON.stringify(
      {
        button,
        sinceOpenMs: now - person.openedAt,
        view: await person.page
          .evaluate(() => (window as unknown as MctWindow).__mctView)
          .then((rows) => rows.map((row) => ({ ...row, t: row.t - person.openedAt })))
          .catch(() => []),
        errors: person.errors,
        pending: pendingApi(person, now),
        api: apiSummary(person),
        aria,
      },
      null,
      2,
    ),
  );
}

/** Per path: requests, governor hold median and max, answer time max (ms). */
function apiSummary(person: Person) {
  const byPath = new Map<string, ApiHit[]>();
  for (const row of person.api) {
    const key = `${row.method} ${row.path.replace(/\?.*$/, "").replace(/\/(?!notifications\b)(p_)?[0-9a-z_-]*\d[0-9a-z_-]{10,}/gi, "/:id")}`;
    byPath.set(key, [...(byPath.get(key) ?? []), row]);
  }
  return [...byPath.entries()]
    .map(([key, rows]) => {
      const holds = rows.filter((row) => row.sent !== null).map((row) => row.sent! - row.asked);
      const waits = rows.filter((row) => row.done !== null).map((row) => row.done! - row.asked);
      return {
        key,
        n: rows.length,
        viaWorker: holds.length,
        holdMedian: median(holds),
        holdMax: holds.length ? Math.max(...holds) : null,
        waitMax: waits.length ? Math.max(...waits) : null,
        open: rows.filter((row) => row.done === null).length,
      };
    })
    .sort((a, b) => (b.holdMax ?? 0) - (a.holdMax ?? 0));
}

/**
 * In every page: the rtc debug log with wall-clock times, the first frame each
 * remote tile shows, open presence links, and the `nolink` / `droplink` faults.
 */
function tapPage({ oddCase, busyPerMin }: { oddCase: string | null; busyPerMin: number }): void {
  const w = window as unknown as MctWindow;
  w.__mctLog = [];
  w.__mctFirst = {};
  w.__mctDropped = 0;
  w.__mctLanes = [];
  // What the page shows, on change: route, channel sections, the call button.
  w.__mctView = [];
  setInterval(() => {
    const text = document.body?.innerText ?? "";
    const view = [
      location.pathname,
      text.includes("Team Chats") ? "teamChats" : "noTeamChats",
      document.querySelector(".meet-workspace__header-start") ? "callButton" : "noCallButton",
      text.includes("Select a channel to start chatting") ? "noSelection" : "",
      text.includes("mct opened channel message") ? "message" : "",
    ].join(" ");
    const last = w.__mctView[w.__mctView.length - 1];
    if (last?.view !== view) w.__mctView.push({ t: Date.now(), view });
  }, 500);
  // The page's signaling-lane messages to the service worker (#2419).
  const post = ServiceWorker.prototype.postMessage;
  ServiceWorker.prototype.postMessage = function (this: ServiceWorker, ...args: unknown[]) {
    const message = args[0] as { type?: string; signal?: string } | null;
    if (message?.type === "wgw-meet-lane" && message.signal) {
      w.__mctLanes.push({ t: Date.now(), signal: message.signal });
    }
    return (post as (...a: unknown[]) => void).apply(this, args);
  } as ServiceWorker["postMessage"];
  if (busyPerMin > 0) {
    setInterval(() => {
      const token = localStorage.getItem("wgw.api.access_token");
      if (!token) return;
      const auth = { Authorization: `Bearer ${token}` };
      void fetch("/api/v1/jmap/session", { headers: auth })
        .then((res) => res.json() as Promise<{ primaryAccounts: Record<string, string> }>)
        .then((session) =>
          fetch("/api/v1/jmap", {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json", "X-WGW-Traffic": "background" },
            body: JSON.stringify({
              using: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:notifications"],
              methodCalls: [
                [
                  "Notification/query",
                  {
                    accountId: session.primaryAccounts["urn:wgw:jmap:notifications"],
                    filter: { isUnread: true },
                    limit: 100,
                  },
                  "q",
                ],
              ],
            }),
          }),
        )
        .catch(() => undefined);
    }, 60_000 / busyPerMin);
  }
  const info = console.info.bind(console);
  console.info = (...args: unknown[]) => {
    const head = typeof args[0] === "string" ? args[0] : "";
    const match = /^\[rtc\]\[meet\](?:\[([^\]]*)\])?\[([^\]]+)\]$/.exec(head);
    if (match) {
      let d: Record<string, unknown> = {};
      try {
        d = JSON.parse(JSON.stringify(args[1] ?? {})) as Record<string, unknown>;
      } catch {
        d = {};
      }
      w.__mctLog.push({ t: Date.now(), peer: match[1] ?? "", event: match[2]!, d });
      return;
    }
    info(...args);
  };

  const open = new Set<RTCDataChannel>();
  w.__presenceOpen = open;
  const decoder = new TextDecoder();
  const isCallSignal = (data: unknown): boolean => {
    if (typeof data === "string") return data.includes("rtc-signal");
    if (data instanceof ArrayBuffer) return decoder.decode(data).includes("rtc-signal");
    if (ArrayBuffer.isView(data)) {
      return decoder
        .decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
        .includes("rtc-signal");
    }
    return false;
  };
  const wire = (channel: RTCDataChannel) => {
    if (channel.label !== "presence") return;
    const opened = () => {
      if (oddCase === "nolink") {
        channel.close();
        return;
      }
      open.add(channel);
    };
    if (channel.readyState === "open") opened();
    channel.addEventListener("open", opened);
    channel.addEventListener("close", () => open.delete(channel));
    if (oddCase === "droplink") {
      const send = channel.send.bind(channel) as (data: unknown) => void;
      channel.send = ((data: unknown) => {
        if (isCallSignal(data)) {
          w.__mctDropped += 1;
          return;
        }
        send(data);
      }) as RTCDataChannel["send"];
    }
  };
  const Native = window.RTCPeerConnection;
  const createDataChannel = Native.prototype.createDataChannel;
  Native.prototype.createDataChannel = function (...args) {
    const channel = createDataChannel.apply(this, args);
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

  setInterval(() => {
    for (const tile of document.querySelectorAll(".meet-peer-tile")) {
      const who = tile.querySelector(".meet-peer-tile__name")?.textContent?.trim();
      if (!who || w.__mctFirst[who] !== undefined) continue;
      for (const video of tile.querySelectorAll("video")) {
        if (video.getVideoPlaybackQuality().totalVideoFrames > 0 && video.videoWidth > 0) {
          w.__mctFirst[who] = Date.now();
          break;
        }
      }
    }
  }, 50);
}

async function presenceOpenCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as MctWindow).__presenceOpen?.size ?? 0);
}

async function firstFrames(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => ({ ...(window as unknown as MctWindow).__mctFirst }));
}

// ---- report --------------------------------------------------------------------------------

type PairRow = {
  viewer: string;
  remote: string;
  /** From the later of the two joins (the guest: from admit click). */
  startAt: number;
  initiator: string | null;
  offerRoute: "link" | "php" | null;
  offerMs: number | null;
  fallbackMs: number | null;
  answerMs: number | null;
  relayAskMs: number | null;
  connectedMs: number | null;
  firstFrameMs: number | null;
  redials: number;
};

async function report(people: number, run: number, opened: Person[]): Promise<void> {
  const logs = new Map<string, LogLine[]>();
  const firsts = new Map<string, Record<string, number>>();
  const dropped = new Map<string, number>();
  const lanes = new Map<string, { t: number; signal: string }[]>();
  const ids = new Map<string, string>();
  for (const person of opened) {
    const state = await person.page.evaluate(() => {
      const w = window as unknown as MctWindow;
      return { log: w.__mctLog, first: w.__mctFirst, dropped: w.__mctDropped, lanes: w.__mctLanes };
    });
    logs.set(person.name, state.log);
    lanes.set(person.name, state.lanes ?? []);
    firsts.set(person.name, state.first);
    dropped.set(person.name, state.dropped);
    for (const line of state.log) {
      if (line.event !== "roster-snapshot") continue;
      for (const peer of (line.d.peers ?? []) as { id: string; name: string }[]) {
        ids.set(peer.id, peer.name);
      }
    }
  }
  const nameOf = (id: unknown) => (typeof id === "string" ? (ids.get(id) ?? id) : null);
  // Names on the roster may carry a knock prefix or a suffix; match by inclusion.
  const isRemote = (id: unknown, remote: string) => {
    const name = nameOf(id);
    return name !== null && (name === remote || name.includes(remote));
  };

  const rows: PairRow[] = [];
  for (const viewer of opened) {
    const log = logs.get(viewer.name) ?? [];
    for (const remote of opened) {
      if (remote === viewer) continue;
      const startAt = Math.max(viewer.joinedAt, remote.joinedAt);
      const about = (line: LogLine) =>
        isRemote(line.d.remoteId ?? line.d.from ?? line.d.to, remote.name);
      const first = (event: string, extra?: (line: LogLine) => boolean) =>
        log.find((line) => line.event === event && about(line) && (!extra || extra(line)));
      const since = (line: LogLine | undefined) => (line ? line.t - startAt : null);
      const offer = first("offer-sent");
      const offerReceived = first("offer-received");
      const initiator = offer ? viewer.name : offerReceived ? remote.name : null;
      let offerRoute: PairRow["offerRoute"] = null;
      if (offer) {
        const remoteId = offer.d.remoteId;
        const php = viewer.posts.some(
          (post) =>
            post.type === "offer" && post.to === remoteId && Math.abs(post.t - offer.t) < 3_000,
        );
        offerRoute = php ? "php" : "link";
      }
      const connected = first(
        "pc-connection-state",
        (line) => line.d.connectionState === "connected",
      );
      const tile = Object.entries(firsts.get(viewer.name) ?? {}).find(
        ([name]) => name === remote.name || name.includes(remote.name),
      );
      rows.push({
        viewer: viewer.name,
        remote: remote.name,
        startAt,
        initiator,
        offerRoute,
        offerMs: since(offer),
        fallbackMs: since(first("peer-link-signal-fallback")),
        answerMs: since(first("answer-received") ?? first("answer-sent")),
        relayAskMs: since(first("relay-request")),
        connectedMs: since(connected),
        firstFrameMs: tile ? tile[1] - startAt : null,
        redials: log.filter((line) => line.event === "peer-connect-start" && about(line)).length,
      });
    }
  }

  const frames = rows.map((row) => row.firstFrameMs);
  const seen = frames.filter((value): value is number => value !== null);
  const joinMinute = opened.map((person) => {
    const hits = person.meter.report(`mct-${person.name}`).timeline;
    return hits.filter(([seconds]) => seconds * 1000 < MINUTE_MS).length;
  });
  const summary = {
    label: LABEL,
    case: CASE,
    people,
    run,
    gapS: GAP_MS / 1000,
    pairs: rows.length,
    missing: frames.length - seen.length,
    firstFrame: {
      median: median(seen),
      p90: pct(seen, 0.9),
      max: seen.length ? Math.max(...seen) : null,
    },
    offersOverLink: rows.filter((row) => row.offerRoute === "link").length,
    offersOverPhp: rows.filter((row) => row.offerRoute === "php").length,
    fallbacks: rows.filter((row) => row.fallbackMs !== null).length,
    relayAsks: rows.filter((row) => row.relayAskMs !== null).length,
    joinMinute: { median: median(joinMinute), max: Math.max(...joinMinute) },
    dropped: Object.fromEntries(dropped),
    busyPerMin: BUSY_PER_MIN,
    messageShown: (() => {
      const shown = opened
        .map((person) => person.messageShownMs)
        .filter((ms): ms is number => ms !== null);
      return {
        seen: shown.length,
        median: median(shown),
        max: shown.length ? Math.max(...shown) : null,
      };
    })(),
    buttonWait: (() => {
      const waits = opened
        .map((person) => person.buttonWaitMs)
        .filter((ms): ms is number => ms !== null);
      return { median: median(waits), max: waits.length ? Math.max(...waits) : null };
    })(),
    apiHoldMax: Math.max(
      0,
      ...opened.flatMap((person) =>
        person.api.filter((row) => row.sent !== null).map((row) => row.sent! - row.asked),
      ),
    ),
    pollHold: (() => {
      const holds = opened.flatMap((person) => person.holds.map((hold) => hold.holdMs));
      return {
        polls: holds.length,
        over1s: holds.filter((ms) => ms > 1_000).length,
        median: median(holds),
        max: holds.length ? Math.max(...holds) : null,
      };
    })(),
    phpPosts: Object.fromEntries(opened.map((person) => [person.name, person.posts.length])),
    rows,
    logs: Object.fromEntries(
      opened.map((person) => [
        person.name,
        {
          joinedAt: person.joinedAt,
          buttonWaitMs: person.buttonWaitMs,
          messageShownMs: person.messageShownMs,
          api: apiSummary(person),
          posts: person.posts,
          holds: person.holds,
          lanes: (lanes.get(person.name) ?? []).map((lane) => ({
            ...lane,
            t: lane.t - person.joinedAt,
          })),
          log: (logs.get(person.name) ?? []).filter(
            (line) => !line.event.startsWith("ice-candidate"),
          ),
        },
      ]),
    ),
  };
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `${LABEL}-${CASE}-${people}p-r${run}.json`);
  fs.writeFileSync(file, JSON.stringify(summary, null, 2));
  const fmt = (value: number | null) => (value === null ? "–" : (value / 1000).toFixed(1));
  const lines = [
    `${LABEL} ${CASE} ${people}p run ${run}: first frame median ${fmt(summary.firstFrame.median)} s, max ${fmt(summary.firstFrame.max)} s, missing ${summary.missing}/${rows.length}, link/php offers ${summary.offersOverLink}/${summary.offersOverPhp}, fallbacks ${summary.fallbacks}, relay asks ${summary.relayAsks}, join minute ${summary.joinMinute.median}/${summary.joinMinute.max}, poll hold max ${fmt(summary.pollHold.max)} s (${summary.pollHold.over1s}/${summary.pollHold.polls} over 1 s)`,
    "| viewer ← remote | init | route | offer | fallback | answer | relay ask | connected | 1st frame | dials |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (row) =>
        `| ${row.viewer} ← ${row.remote} | ${row.initiator === row.viewer ? "me" : "them"} | ${row.offerRoute ?? "–"} | ${fmt(row.offerMs)} | ${fmt(row.fallbackMs)} | ${fmt(row.answerMs)} | ${fmt(row.relayAskMs)} | ${fmt(row.connectedMs)} | ${fmt(row.firstFrameMs)} | ${row.redials} |`,
    ),
  ];
  console.log(lines.join("\n"));
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

function pct(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
}

// ---- fixtures ------------------------------------------------------------------------------

function displayName(user: string): string {
  return `Connect ${user.slice(-2)}`;
}

/** Team channels until there are at least WGW_MCT_SEED_CHANNELS. */
async function seedChannels(member: string): Promise<void> {
  if (SEED_CHANNELS <= 0) return;
  const listed = await api(member, "GET", "/chat/channels");
  const rows = Array.isArray(listed.json)
    ? listed.json
    : ((listed.json as { list?: unknown[] } | null)?.list ?? []);
  for (let index = rows.length; index < SEED_CHANNELS; index += 1) {
    await teamChannel(`Seed ${index} ${Date.now().toString(36)}`);
  }
}

/** Accounts e2e-mct-01 … NN, all in one Team and in no other, created once. */
async function mctUsers(count: number): Promise<string[]> {
  const users = Array.from(
    { length: count },
    (_, index) => `e2e-mct-${String(index + 1).padStart(2, "0")}`,
  );
  for (const user of users) {
    ensureAdmin(
      await adminCreateUser(OWNER, {
        username: user,
        password: passwordFor(user),
        displayName: displayName(user),
        email: `${user}@example.test`,
      }),
      `create ${user}`,
      { allowExisting: true },
    );
  }
  ensureAdmin(await adminCreateTeam(OWNER, TEAM, "Connect time"), "create Team", {
    allowExisting: true,
  });
  for (const user of users) {
    ensureAdmin(await adminAddTeamMember(OWNER, TEAM, user), `add ${user}`, {
      allowExisting: true,
    });
  }
  return users;
}

/** A fresh channel in the Team (the admin adds it as Team admin, then leaves the Team). */
async function teamChannel(name: string): Promise<string> {
  ensureAdmin(await adminAddTeamMember(OWNER, TEAM, OWNER), "admin in", { allowExisting: true });
  ensureCreated(await setTeamAdmin(OWNER, TEAM, OWNER, true), "Team admin");
  const created = await api(OWNER, "POST", "/chat/channels", {
    name,
    kind: "channel",
    groupSlug: TEAM,
  });
  if (created.status !== 201) {
    throw new Error(`Create channel ${created.status}: ${JSON.stringify(created.json)}`);
  }
  await adminRemoveTeamMember(OWNER, TEAM, OWNER);
  return (created.json as { id: string }).id;
}

/** A meeting room with a guest code, created by the first member. */
async function meetingRoom(): Promise<string> {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const block = () =>
    Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  const room = `${block()}-${block()}-${block()}`;
  const created = await api("e2e-mct-01", "POST", "/chat/channels", {
    name: `Connect guest ${room}`,
    kind: "meeting",
    guestRoomCode: room,
  });
  if (created.status !== 201 && created.status !== 200) {
    throw new Error(`Create meeting ${created.status}: ${JSON.stringify(created.json)}`);
  }
  return room;
}

/** 200/201/204, or 400 "already …" for something a previous run created. */
function ensureCreated(res: { status: number; json: unknown }, what: string): void {
  if (res.status === 200 || res.status === 201 || res.status === 204) return;
  const error = (res.json as { error?: string } | null)?.error ?? "";
  if (res.status === 400 && /already/i.test(error)) return;
  throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
}
