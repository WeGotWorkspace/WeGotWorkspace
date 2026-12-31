import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page, type Request } from "./helpers/live-test";
import { saveAdminSettings } from "./helpers/admin-settings";
import { api, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import { installMeetDataChannelProbe, meetDcOpenCount } from "./helpers/meet-guest-chat";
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
 * Manual measurement for #2545, skipped unless `WGW_MEET_MEASURE=1`: the join
 * budget behind a room cap of 12, the default with Pass video on (docs/realtime-capacity.md).
 *
 * N fresh Team members open one Team channel in Meet, wait until each holds a
 * presence link to every other, then join the call audio only, 3 s apart. For
 * each member it counts every API request the browser sends in the 60 s after
 * its own Join click (its "join minute", all endpoints, service worker fetches
 * included), and the busiest 60 s anywhere from that click until the last
 * member's join minute is over. A shared host bans an IP above 60 requests a
 * minute, so no member may pass 60.
 *
 *   WGW_MEET_MEASURE=1 WGW_APPS_E2E_NO_SERVER=1 \
 *   WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<app port> WGW_E2E_API_URL=http://127.0.0.1:<api port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-join-budget-measure.spec.ts
 *
 * Optional: `WGW_MEET_MEASURE_PEOPLE` (default `6,12`), `WGW_MEET_MEASURE_GAP_S`
 * (default 3), `WGW_MEET_MEASURE_OUT` for the JSON reports (default
 * `test-results/meet-join-budget`). All members share one Chromium, so run it
 * on a machine with room to spare, on power, with nothing else measuring.
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const SIZES = (process.env.WGW_MEET_MEASURE_PEOPLE ?? "6,12")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => value >= 2);
const GAP_MS = Number(process.env.WGW_MEET_MEASURE_GAP_S ?? 3) * 1000;
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-join-budget");
/** Requests per minute from one IP before a shared host bans it (#2284). */
const HOST_LIMIT = 60;
const MINUTE_MS = 60_000;
const TEAM = "e2e-join-budget";
const SIGNAL_TYPES = new Set(["offer", "answer", "ice"]);

// The meter counts the service worker's own fetches too; must be set before the browser starts.
if (MEASURE) process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

type Person = {
  user: string;
  context: BrowserContext;
  page: Page;
  meter: TrafficMeter;
  /** Offer, answer and ICE this browser posted to the call room (PHP) after its join. */
  signalPosts: number;
  joinedAt: number;
};

type Row = {
  user: string;
  order: number;
  joinMinute: number;
  busiest60s: number;
  /** Signaling rooms (the call and the Team presence room) in the join minute. */
  roomsJoinMinute: number;
  signalPostsToPhp: number;
  callLinks: number;
  topEndpoints: Record<string, number>;
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
};

for (const people of SIZES) {
  test(`${people} Team members joining ${GAP_MS / 1000} s apart stay under ${HOST_LIMIT} requests in the join minute`, async ({
    browser,
  }) => {
    test.setTimeout(20 * 60_000);
    const users = await budgetUsers(Math.max(...SIZES));
    const members = users.slice(0, people);
    // The cap is a fixed 12. Pass video on stays tied to more than 8 people, as
    // when this was first measured (#2627), so the numbers stay comparable.
    await saveAdminSettings({ values: { meet_relay_tree: people > 8 } });
    const channelId = await teamChannel(`Join budget ${people} ${Date.now().toString(36)}`);
    const opened: Person[] = [];

    try {
      for (const user of members) {
        opened.push(await openPerson(browser, user, channelId));
        await opened[0]!.page.waitForTimeout(1_000);
      }
      // Every member holds a presence link to every other before anyone joins.
      for (const person of opened) {
        await expect
          .poll(() => presenceOpenCount(person.page), {
            message: `${person.user} presence links`,
            timeout: 180_000,
          })
          .toBeGreaterThanOrEqual(people - 1);
      }

      for (const [index, person] of opened.entries()) {
        await joinAudioOnly(person, index === 0);
        if (index < opened.length - 1) await person.page.waitForTimeout(GAP_MS);
      }
      for (const person of opened) {
        await expect
          .poll(() => meetDcOpenCount(person.page), {
            message: `${person.user} call links`,
            timeout: 120_000,
          })
          .toBeGreaterThanOrEqual(people - 1);
      }
      // Until the last member's join minute is over.
      const lastJoin = Math.max(...opened.map((person) => person.joinedAt));
      await opened[0]!.page.waitForTimeout(Math.max(0, lastJoin + MINUTE_MS + 2_000 - Date.now()));

      const rows: Row[] = [];
      for (const [order, person] of opened.entries()) {
        const report = person.meter.report(`meet-join-${people}-${person.user}`);
        const hits = report.timeline.map(([seconds, , group]) => ({ ms: seconds * 1000, group }));
        const inMinute = hits.filter((hit) => hit.ms < MINUTE_MS);
        const endpoints = new Map<string, number>();
        for (const hit of inMinute) endpoints.set(hit.group, (endpoints.get(hit.group) ?? 0) + 1);
        rows.push({
          user: person.user,
          order: order + 1,
          joinMinute: inMinute.length,
          busiest60s: busiest(hits.map((hit) => hit.ms)),
          roomsJoinMinute: inMinute.filter((hit) => hit.group.includes("/rooms/{id}")).length,
          signalPostsToPhp: person.signalPosts,
          callLinks: await meetDcOpenCount(person.page),
          topEndpoints: Object.fromEntries(
            [...endpoints.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
          ),
        });
      }
      report(people, rows);
      for (const row of rows) {
        expect(row.joinMinute, `${row.user} requests in its join minute`).toBeLessThanOrEqual(
          HOST_LIMIT,
        );
      }
    } finally {
      for (const person of opened) {
        await person.page
          .getByRole("button", { name: "Leave" })
          .first()
          .click({ timeout: 5_000 })
          .catch(() => {});
      }
      for (const person of opened) await person.context.close();
    }
  });
}

/** Busiest count of timestamps (ms) inside any 60 s window. */
function busiest(times: number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  let lo = 0;
  for (let hi = 0; hi < sorted.length; hi += 1) {
    while (sorted[hi]! - sorted[lo]! >= MINUTE_MS) lo += 1;
    best = Math.max(best, hi - lo + 1);
  }
  return best;
}

function report(people: number, rows: Row[]): void {
  fs.mkdirSync(OUT, { recursive: true });
  const joinMinute = rows.map((row) => row.joinMinute);
  const busiest60s = rows.map((row) => row.busiest60s);
  const summary = {
    people,
    gapS: GAP_MS / 1000,
    joinMinute: { median: median(joinMinute), max: Math.max(...joinMinute) },
    busiest60s: { median: median(busiest60s), max: Math.max(...busiest60s) },
    signalPostsToPhp: rows.reduce((total, row) => total + row.signalPostsToPhp, 0),
    rows,
  };
  fs.writeFileSync(path.join(OUT, `join-${people}.json`), JSON.stringify(summary, null, 2));
  const lines = [
    `| ${people} people, ${GAP_MS / 1000} s apart | join minute | busiest 60 s | rooms (join minute) | offer/answer/ICE to PHP | call links |`,
    "|---|---|---|---|---|---|",
    ...rows.map(
      (row) =>
        `| #${row.order} ${row.user} | ${row.joinMinute} | ${row.busiest60s} | ${row.roomsJoinMinute} | ${row.signalPostsToPhp} | ${row.callLinks} |`,
    ),
    `| median / max | ${summary.joinMinute.median} / ${summary.joinMinute.max} | ${summary.busiest60s.median} / ${summary.busiest60s.max} | | ${summary.signalPostsToPhp} in all | |`,
  ];
  console.log(lines.join("\n"));
  test.info().annotations.push({ type: `join-${people}`, description: lines.join("\n") });
}

async function openPerson(
  browser: Parameters<typeof openUser>[0],
  user: string,
  channelId: string,
): Promise<Person> {
  const context = await openUser(browser, user, { viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(["camera", "microphone"]);
  await installMeetDataChannelProbe(context);
  await context.addInitScript(tapPresenceChannels);
  const meter = new TrafficMeter(context);
  const page = await context.newPage();
  meter.name(page, user);
  const person: Person = { user, context, page, meter, signalPosts: 0, joinedAt: 0 };
  page.on("request", (request: Request) => {
    // The call room only, after this member joined: presence rooms (`p_…`) dial over PHP on open.
    const room = /\/api\/v1\/rooms\/([^/]+)\/events/.exec(request.url())?.[1];
    if (request.method() !== "POST" || !room || room.startsWith("p_") || !person.joinedAt) return;
    try {
      const body = JSON.parse(request.postData() ?? "{}") as { type?: string };
      if (body.type && SIGNAL_TYPES.has(body.type)) person.signalPosts += 1;
    } catch {
      // Not JSON: not a signal.
    }
  });
  await page.goto(`/meet/channels/${channelId}`);
  return person;
}

/** "Meet (Audio Only)" for the first, "Join (Audio Only)" for the rest; the meter starts at the click. */
async function joinAudioOnly(person: Person, first: boolean): Promise<void> {
  const { page } = person;
  const more = page.getByRole("button", { name: "More call options" }).filter({ visible: true });
  await more.first().waitFor({ timeout: 60_000 });
  // The first click opens the menu; counting starts with it, as a person's join does.
  person.meter.start();
  person.joinedAt = Date.now();
  await more.first().click();
  await page
    .getByRole("menuitem", { name: first ? "Meet (Audio Only)" : "Join (Audio Only)" })
    .first()
    .click();
  await expect(page.getByRole("button", { name: "Leave" }).first()).toBeVisible({
    timeout: 30_000,
  });
}

type PresenceTapWindow = Window & { __presenceOpen: Set<RTCDataChannel> };

/** Tracks open `presence` data channels (one per Team member this browser is linked to). */
function tapPresenceChannels(): void {
  const open = new Set<RTCDataChannel>();
  (window as unknown as PresenceTapWindow).__presenceOpen = open;
  const wire = (channel: RTCDataChannel) => {
    if (channel.label !== "presence") return;
    if (channel.readyState === "open") open.add(channel);
    channel.addEventListener("open", () => open.add(channel));
    channel.addEventListener("close", () => open.delete(channel));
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
}

async function presenceOpenCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as PresenceTapWindow).__presenceOpen?.size ?? 0);
}

/** Accounts e2e-budget-01 … NN, all in one Team and in no other, created once. */
async function budgetUsers(count: number): Promise<string[]> {
  const users = Array.from(
    { length: count },
    (_, index) => `e2e-budget-${String(index + 1).padStart(2, "0")}`,
  );
  for (const user of users) {
    ensureAdmin(
      await adminCreateUser(OWNER, {
        username: user,
        password: passwordFor(user),
        displayName: `Budget ${user.slice(-2)}`,
        email: `${user}@example.test`,
      }),
      `create ${user}`,
      { allowExisting: true },
    );
  }
  ensureAdmin(await adminCreateTeam(OWNER, TEAM, "Join budget"), "create Team", {
    allowExisting: true,
  });
  for (const user of users) {
    ensureAdmin(await adminAddTeamMember(OWNER, TEAM, user), `add ${user}`, {
      allowExisting: true,
    });
  }
  return users;
}

/**
 * A fresh channel in the Team. A named Team channel is added by a Team admin,
 * so the admin joins, adds it and leaves again: on a long-lived stack the admin
 * sits in many Teams, and its presence polls would skew nothing here but its own.
 */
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

/** 200/201/204, or 400 "already …" for something a previous run created. */
function ensureCreated(res: { status: number; json: unknown }, what: string): void {
  if (res.status === 200 || res.status === 201 || res.status === 204) return;
  const error = (res.json as { error?: string } | null)?.error ?? "";
  if (res.status === 400 && /already/i.test(error)) return;
  throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`);
}
