import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { liveBellTiming } from "./helpers/bell-cadence-live";
import { api, chatMessageId, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import { DEFAULT_PUSH_TIMING } from "../src/lib/jmap-client/push/event-source-transport";
import { dropMesh, recordPushRequests } from "./helpers/mesh-spy";
import {
  commentsPanel,
  openWakeWorld,
  percentile,
  seenAt,
  watchForText,
  type WakeWorld,
} from "./helpers/room-wake-world";
import { TrafficMeter } from "./helpers/traffic-meter";

/**
 * The doorbell's slow class (#2984, Epic #2980): on the `shared` profile a browser linked to
 * every colleague in its rooms reads the bell every 15 s instead of 5 s, because every UI write
 * wakes the room (#2983). Run on a production preview build.
 *
 * Always runs (live tier): a linked member's bell reads per minute, and a change made outside
 * the UI (the API, as DAV, MCP or a job would) shows within one slow interval plus a pull.
 *
 * Manual measurement, skipped unless `WGW_BELL_MEASURE=1` (one Chromium holds many people, so
 * run it alone, on power): an office of 10 idle Team members and an 8-person audio call, every
 * API request of every browser counted together, as the host counts one address. Both must
 * stay under the host's 60 requests a minute. `WGW_BELL_MEASURE_OUT` for the JSON reports
 * (default `test-results/bell-slow-class`).
 */

const MEASURE = process.env.WGW_BELL_MEASURE === "1";
const OUT = process.env.WGW_BELL_MEASURE_OUT ?? path.join("test-results", "bell-slow-class");
/** Requests per minute from one address before a shared host bans it (#2284). */
const HOST_LIMIT = 60;
const MINUTE_MS = 60_000;
const PULL_MS = 1_500;
/** The link must hold 30 s before the slow class applies (`meshLinkedHoldMs`), plus margin. */
const HOLD_MS = 40_000;
const OUTSIDE_WRITES = 4;

// The meter counts the service worker's own fetches too; must be set before the browser starts.
if (MEASURE) process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

test("a linked member reads the bell every slow interval, and an outside change shows within one", async ({
  browser,
}) => {
  test.setTimeout(10 * 60_000);
  const bell = await liveBellTiming();
  test.skip(bell.slowClassMs === null, "this install announces no slow class (not `shared`)");
  const slow = bell.slowClassMs!;
  const world = await openWakeWorld(browser);
  try {
    await world.leadTask.waitForTimeout(HOLD_MS);

    // A quiet minute: nobody writes, so every read is a regular one.
    const quietFrom = Date.now();
    await world.leadTask.waitForTimeout(MINUTE_MS);
    const perMinute = (reads: number[]) =>
      reads.filter((at) => at >= quietFrom && at < quietFrom + MINUTE_MS).length;
    const mateReads = perMinute(world.people.mate.reads);
    const leadReads = perMinute(world.people.lead.reads);

    // Outside the UI: the API writes, no browser sends a wake. Only the bell can bring it.
    const delays: number[] = [];
    const missed: string[] = [];
    for (let index = 0; index < OUTSIDE_WRITES; index += 1) {
      const text = `Outside ${world.run} ${index}`;
      await watchForText(world.mateTask, text);
      await watchForText(world.collaboratorTask, text);
      const at = await outsideComment(world, text);
      for (const tab of [world.mateTask, world.collaboratorTask]) {
        const shown = await expect
          .poll(() => seenAt(tab, text), { timeout: slow + PULL_MS + 10_000, intervals: [250] })
          .not.toBeNull()
          .then(() => seenAt(tab, text))
          .catch(() => null);
        if (shown === null)
          missed.push(`${tab === world.mateTask ? "mate" : "collaborator"} ${index}`);
        else delays.push(shown - at);
      }
      // Spread over the bell's phase.
      await world.leadTask.waitForTimeout(7_000 + index * 3_000);
    }

    const summary =
      `slow class ${slow} ms (retry ${bell.retryMs}); bell reads in a quiet minute: mate ${mateReads}, ` +
      `lead ${leadReads}; outside change (n=${delays.length}): p50 ${percentile(delays, 50)} / ` +
      `p95 ${percentile(delays, 95)} / max ${Math.max(0, ...delays)} ms; missed ${missed.length}`;
    test.info().annotations.push({ type: "bell", description: summary });
    console.log(`[bell-slow-class] ${summary}`);

    expect(missed, "outside changes that never showed").toEqual([]);
    expect(
      Math.max(...delays),
      "an outside change shows within one slow interval and a pull",
    ).toBeLessThanOrEqual(slow + PULL_MS);
    // 60 000 / 15 000 = 4, plus one for the window's edge.
    expect(mateReads, "a linked member's bell reads in a quiet minute").toBeLessThanOrEqual(
      Math.ceil(MINUTE_MS / slow) + 1,
    );
  } finally {
    await world.close();
  }
});

test("a lost link takes the browser out of the slow class at once", async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  const bell = await liveBellTiming();
  test.skip(bell.slowClassMs === null, "this install announces no slow class (not `shared`)");
  const slow = bell.slowClassMs!;
  // The pace of a browser without a link: the regular interval, or the idle one if that is longer.
  const unlinked = Math.max(bell.retryMs, DEFAULT_PUSH_TIMING.idleRetryMs);
  const world = await openWakeWorld(browser);
  let stopCut = () => {};
  try {
    await world.leadTask.waitForTimeout(HOLD_MS);

    // Slow class while linked.
    const linkedFrom = Date.now();
    await world.leadTask.waitForTimeout(30_000);
    const linkedReads = world.people.mate.reads.filter(
      (at) => at >= linkedFrom && at < linkedFrom + 30_000,
    ).length;
    expect(linkedReads, "the mate's bell reads in 30 s while linked").toBeLessThanOrEqual(
      Math.ceil(30_000 / slow) + 1,
    );

    // Cut the mate's mesh and keep it cut.
    const cutAt = Date.now();
    let cutting = true;
    const cut = () => {
      if (cutting) void dropMesh(world.mateTask).catch(() => 0);
    };
    cut();
    const timer = setInterval(cut, 500);
    stopCut = () => {
      cutting = false;
      clearInterval(timer);
    };

    // The slow wait ends with the link: the first read comes at the unlinked pace.
    await expect
      .poll(() => world.people.mate.reads.some((at) => at >= cutAt), {
        timeout: unlinked + 1_000,
        intervals: [250],
        message: "a bell read right after the cut",
      })
      .toBe(true);

    // Then the reads keep the unlinked pace, none waits a slow interval.
    const windowFrom = Date.now();
    await world.leadTask.waitForTimeout(30_000);
    const times = world.people.mate.reads.filter((at) => at >= cutAt && at <= Date.now());
    const edges = [windowFrom, ...times.filter((at) => at >= windowFrom), Date.now()];
    const gaps = edges.slice(1).map((at, index) => at - edges[index]!);
    expect(
      Math.max(...gaps),
      "longest gap between the mate's bell reads while cut",
    ).toBeLessThanOrEqual(unlinked + 1_000);

    // A lead UI write reaches the mate by the bell alone, at the unlinked pace.
    const text = `Cut ${world.run}`;
    await watchForText(world.mateTask, text);
    const written = world.leadTask.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/threads\/task\/[^/]+\/entries$/.test(new URL(response.url()).pathname),
    );
    await commentsPanel(world.leadTask).locator(".ProseMirror").click();
    await world.leadTask.keyboard.type(text);
    await world.leadTask.keyboard.press("Enter");
    expect((await written).status()).toBeLessThan(300);
    const at = Date.now();
    await expect
      .poll(() => seenAt(world.mateTask, text), {
        timeout: unlinked + PULL_MS + 2_000,
        intervals: [250],
      })
      .not.toBeNull();
    const shown = (await seenAt(world.mateTask, text))!;
    expect(shown - at, "a write shows at the unlinked pace plus a pull").toBeLessThanOrEqual(
      unlinked + PULL_MS,
    );
  } finally {
    stopCut();
    await world.close();
  }
});

/** A task comment written through the API, not the app: no browser wakes anyone for it. */
async function outsideComment(world: WakeWorld, text: string): Promise<number> {
  const res = await api(
    world.lead,
    "POST",
    `/threads/task/${encodeURIComponent(world.taskId)}/entries`,
    {
      id: chatMessageId(),
      body: text,
    },
  );
  if (res.status >= 300)
    throw new Error(`outside comment ${res.status}: ${JSON.stringify(res.json)}`);
  return Date.now();
}

type Seat = {
  user: string;
  context: BrowserContext;
  page: Page;
  meter: TrafficMeter;
  reads: number[];
};

test.describe("one address (manual: WGW_BELL_MEASURE=1)", () => {
  test.skip(!MEASURE, "manual measurement: set WGW_BELL_MEASURE=1");
  test.describe.configure({ mode: "serial" });

  test("an office of 10 idle Team members stays under 60 requests a minute", async ({
    browser,
  }) => {
    test.setTimeout(20 * 60_000);
    const users = await officeUsers("e2e-bell-office", "e2e-bell-o", 10);
    const seats: Seat[] = [];
    try {
      for (const user of users) seats.push(await openSeat(browser, user, "/tasks"));
      await linkedToAll(seats);
      await steadyMinute(seats, "office-10-idle");
    } finally {
      for (const seat of seats) await seat.context.close().catch(() => {});
    }
  });

  test("an 8-person audio call stays under 60 requests a minute", async ({ browser }) => {
    test.setTimeout(20 * 60_000);
    const users = await officeUsers("e2e-bell-call", "e2e-bell-c", 8);
    const channelId = await teamChannel("e2e-bell-call", `Bell call ${Date.now().toString(36)}`);
    const seats: Seat[] = [];
    try {
      for (const user of users) {
        const seat = await openSeat(browser, user, `/meet/channels/${channelId}`);
        await seat.context.grantPermissions(["camera", "microphone"]);
        seats.push(seat);
      }
      await linkedToAll(seats);
      for (const [index, seat] of seats.entries()) await joinAudioOnly(seat.page, index === 0);
      await steadyMinute(seats, "call-8-audio");
    } finally {
      for (const seat of seats) {
        await seat.page
          .getByRole("button", { name: "Leave" })
          .first()
          .click({ timeout: 5_000 })
          .catch(() => {});
      }
      for (const seat of seats) await seat.context.close().catch(() => {});
    }
  });
});

async function openSeat(
  browser: Parameters<typeof openUser>[0],
  user: string,
  path: string,
): Promise<Seat> {
  const context = await openUser(browser, user, { viewport: { width: 1280, height: 800 } });
  await context.addInitScript(tapPresenceChannels);
  const meter = new TrafficMeter(context);
  const reads = recordPushRequests(context);
  const page = await context.newPage();
  meter.name(page, user);
  await page.goto(path);
  return { user, context, page, meter, reads };
}

/** Every seat holds a presence link to every other, then the link holds long enough to count. */
async function linkedToAll(seats: Seat[]): Promise<void> {
  for (const seat of seats) {
    await expect
      .poll(() => presenceOpenCount(seat.page), {
        message: `${seat.user} presence links`,
        timeout: 240_000,
      })
      .toBeGreaterThanOrEqual(seats.length - 1);
  }
  await seats[0]!.page.waitForTimeout(HOLD_MS);
}

/** Counts every API request of every seat for one minute; the sum is what one address sends. */
async function steadyMinute(seats: Seat[], scenario: string): Promise<void> {
  // Past any join or first-sync burst.
  await seats[0]!.page.waitForTimeout(20_000);
  for (const seat of seats) seat.meter.start();
  const from = Date.now();
  await seats[0]!.page.waitForTimeout(MINUTE_MS);
  const rows = seats.map((seat) => {
    const report = seat.meter.report(`${scenario}-${seat.user}`);
    return {
      user: seat.user,
      requests: report.total,
      bellReads: seat.reads.filter((at) => at >= from && at < from + MINUTE_MS).length,
      top: Object.fromEntries(
        Object.entries(report.byGroup)
          .slice(0, 5)
          .map(([k, v]) => [k, v.total]),
      ),
    };
  });
  const total = rows.reduce((sum, row) => sum + row.requests, 0);
  const bellReads = rows.map((row) => row.bellReads);
  const summary =
    `${scenario}: ${seats.length} browsers, ${total} requests in one minute together; ` +
    `bell reads per person p50 ${percentile(bellReads, 50)} / max ${Math.max(...bellReads)}`;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${scenario}.json`), JSON.stringify({ total, rows }, null, 2));
  test.info().annotations.push({ type: scenario, description: summary });
  console.log(`[bell-slow-class] ${summary}`);
  expect(total, `${scenario}: requests a minute behind one address`).toBeLessThan(HOST_LIMIT);
}

async function joinAudioOnly(page: Page, first: boolean): Promise<void> {
  const more = page.getByRole("button", { name: "More call options" }).filter({ visible: true });
  await more.first().waitFor({ timeout: 60_000 });
  await more.first().click();
  await page
    .getByRole("menuitem", { name: first ? "Meet (Audio Only)" : "Join (Audio Only)" })
    .first()
    .click();
  await expect(page.getByRole("button", { name: "Leave" }).first()).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(3_000);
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

/** `prefix01` … `prefixNN`, all in one Team and in no other, created once. */
async function officeUsers(team: string, prefix: string, count: number): Promise<string[]> {
  const users = Array.from(
    { length: count },
    (_, index) => `${prefix}${String(index + 1).padStart(2, "0")}`,
  );
  for (const user of users) {
    ensureCreated(
      await api(OWNER, "POST", "/admin/users", {
        username: user,
        password: passwordFor(user),
        displayName: `Bell ${user.slice(-2)}`,
        email: `${user}@example.test`,
      }),
      `create ${user}`,
    );
  }
  ensureCreated(
    await api(OWNER, "POST", "/admin/groups", { slug: team, displayName: team }),
    "create Team",
  );
  for (const user of users) {
    ensureCreated(await api(OWNER, "PUT", `/admin/groups/${team}/members/${user}`), `add ${user}`);
  }
  return users;
}

/** A fresh channel in the Team; the admin joins to add it and leaves, so its polls skew nothing. */
async function teamChannel(team: string, name: string): Promise<string> {
  ensureCreated(await api(OWNER, "PUT", `/admin/groups/${team}/members/${OWNER}`), "admin in");
  ensureCreated(await api(OWNER, "PUT", `/teams/${team}/admins/${OWNER}`), "Team admin");
  const created = await api(OWNER, "POST", "/chat/channels", {
    name,
    kind: "channel",
    groupSlug: team,
  });
  if (created.status !== 201)
    throw new Error(`Create channel ${created.status}: ${JSON.stringify(created.json)}`);
  await api(OWNER, "DELETE", `/admin/groups/${team}/members/${OWNER}`);
  return (created.json as { id: string }).id;
}

/** 200/201/204, or 400/409/422 "already …" for something a previous run created. */
function ensureCreated(res: { status: number; json: unknown }, what: string): void {
  if (res.status === 200 || res.status === 201 || res.status === 204) return;
  const error = JSON.stringify(res.json ?? "");
  if ([400, 409, 422].includes(res.status) && /already|exists|taken/i.test(error)) return;
  throw new Error(`${what}: ${res.status} ${error}`);
}
