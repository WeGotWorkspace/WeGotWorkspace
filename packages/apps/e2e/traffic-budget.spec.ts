import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Page, type Request } from "./helpers/live-test";
import { allowHiding, setHidden } from "./helpers/hidden-tab";
import { contactsJmap, createContactCards } from "./helpers/contacts-jmap";
import { docsUrlForFile, E2E_GROUP_ROOT, seedDocAtPath } from "./helpers/docs-live";
import { api, apiToken, openUser, OWNER, passwordFor, sleep } from "./helpers/live-matrix";
import { saveCalendarSetting } from "./helpers/calendar-settings-jmap";
import {
  cachedAudience,
  meshOpen,
  pushConnected,
  recordPushRequests,
  spyCount,
  spyOnMesh,
  writerCreatesTask,
} from "./helpers/mesh-spy";
import {
  cleanUpCase,
  createList,
  createTask,
  ensureTasksTeam,
  openTasksTab,
  revealTask,
  shareList,
  showAllTasks,
  TEAMMATE,
} from "./helpers/tasks-matrix";
import { isTaskChangesPull } from "./helpers/tasks-jmap";
import {
  BUDGET,
  endpointGroup,
  overBudget,
  TrafficMeter,
  writeReport,
  type TrafficReport,
} from "./helpers/traffic-meter";
import { collaboratorWorld } from "./helpers/project-collaborators";
import {
  adminAddTeamMember,
  adminCreateTeam,
  adminCreateUser,
  adminDeleteTeam,
} from "./helpers/admin-jmap";

/**
 * Shared hosting traffic budget: how many requests one browser of one user
 * sends per minute. A shared host's firewall counts per IP, so every tab,
 * PWA window and device behind one router adds up (a host flagged "more than
 * 60 per minute" as automated). Measures; the numbers go in the report.
 *
 * How to run it, what the numbers mean and how to cross-check them with the
 * API server log: docs/realtime-capacity.md ("Measuring the browser budget").
 * `WGW_TRAFFIC_ENFORCE=1` fails a scenario that breaks the Epic #2284 budget;
 * without it the run only reports.
 */

const MINUTES = Number(process.env.WGW_TRAFFIC_MINUTES ?? "3");
const WINDOW_MS = MINUTES * 60_000;
const ENFORCE = process.env.WGW_TRAFFIC_ENFORCE === "1";
const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
/** Contacts in the cold-start book and docs in the Team folder (Epic #2284: 2000 contacts, 40 docs). */
const COLD_CONTACTS = Number(process.env.WGW_TRAFFIC_CONTACTS ?? "2000");
const COLD_DOCS = Number(process.env.WGW_TRAFFIC_DOCS ?? "40");

/** Prints the budget lines a report breaks and, when enforcing, fails the scenario. */
function check(report: TrafficReport, limits: Parameters<typeof overBudget>[1]): void {
  const broken = overBudget(report, limits);
  for (const line of broken) console.log(`[traffic] OVER BUDGET ${report.scenario}: ${line}`);
  if (ENFORCE && broken.length > 0) {
    throw new Error(`${report.scenario} is over the traffic budget: ${broken.join("; ")}`);
  }
}

test.use({ storageState: { cookies: [], origins: [] } });

async function seedDoc(): Promise<string> {
  const apiPath = `${E2E_GROUP_ROOT}/traffic-${Date.now().toString(36)}.md`;
  await seedDocAtPath(apiPath, "# Traffic\n\nSomething to read.\n");
  return apiPath;
}

/** Five tabs of one browser, as a user keeps the suite open: Docs (a document), Calendar, Contacts, Tasks, Drive. */
async function openSuite(context: BrowserContext, meter: TrafficMeter): Promise<Page[]> {
  const doc = await seedDoc();
  const routes: [string, string][] = [
    ["docs", docsUrlForFile(doc)],
    ["calendar", "/calendar"],
    ["contacts", "/contacts/all"],
    ["tasks", "/tasks"],
    ["drive", "/drive"],
  ];
  const tabs: Page[] = [];
  for (const [tag, route] of routes) {
    const tab = await context.newPage();
    meter.name(tab, tag);
    await tab.goto(route);
    tabs.push(tab);
  }
  await tabs[0]!.locator(".ProseMirror").waitFor({ timeout: 30_000 });
  // Settle: first loads and the offline downloads are not the steady state.
  await sleep(30_000);
  for (const tab of tabs.slice(1)) await setHidden(tab, true);
  await sleep(5_000);
  return tabs;
}

test("one Docs tab, idle", async ({ browser }) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  const tab = await context.newPage();
  meter.name(tab, "docs");
  await tab.goto(docsUrlForFile(await seedDoc()));
  await tab.locator(".ProseMirror").waitFor({ timeout: 30_000 });
  await sleep(30_000);
  meter.start();
  await sleep(WINDOW_MS);
  check(meter.report("docs-one-tab-idle"), {
    lastMinute: BUDGET.idlePerMinute,
    per10s: BUDGET.per10s,
  });
  await context.close();
});

/**
 * Project rooms (#2841): a member's Meet tab idles on a Team channel (no Project room), then on
 * the channel of a Project with a collaborator (one extra room). The first must match a member
 * without Projects; the second may add one room's idle polls and nothing else.
 */
test("one Meet tab, idle, without and with a Project room", async ({ browser }) => {
  test.setTimeout(2 * WINDOW_MS + 180_000);
  const { run, lead, team, project } = await collaboratorWorld();
  const teamChannel = (
    (
      await api(lead, "POST", "/chat/channels", {
        name: `General ${run}`,
        kind: "channel",
        groupSlug: team,
      })
    ).json as { id: string }
  ).id;
  const context = await openUser(browser, lead);
  await allowHiding(context);
  const tab = await context.newPage();
  const joined: string[] = [];
  tab.on("response", (response) => {
    const match = /\/rooms\/([^/]+)\/participants$/.exec(decodeURIComponent(response.url()));
    if (match && response.request().method() === "POST" && response.ok()) joined.push(match[1]!);
  });
  const measure = async (channel: string, scenario: string) => {
    await tab.goto(`/meet/channels/${encodeURIComponent(channel)}`);
    await sleep(30_000);
    const meter = new TrafficMeter(context);
    meter.name(tab, "meet");
    meter.start();
    await sleep(WINDOW_MS);
    const report = meter.report(scenario);
    writeReport(scenario, report);
    check(report, { lastMinute: BUDGET.idlePerMinute, per10s: BUDGET.per10s });
    return report;
  };
  const without = await measure(teamChannel, "meet-idle-team-channel");
  expect(joined, "no Project room on a Team channel").not.toContain(`p_projects.${project.id}`);
  const withRoom = await measure(project.resources.channelId, "meet-idle-project-room");
  expect(joined, "the Project channel joins its room").toContain(`p_projects.${project.id}`);
  const rooms = (report: TrafficReport) =>
    Object.entries(report.byGroup)
      .filter(([group]) => group.includes("/rooms/"))
      .reduce((sum, [, value]) => sum + value.perMin, 0);
  console.log(
    `[traffic] Project room: ${without.perMinuteAvg}/min -> ${withRoom.perMinuteAvg}/min; room polls ${rooms(without)} -> ${rooms(withRoom)}/min`,
  );
  // One extra room's idle polls at most; nothing else changes.
  expect(withRoom.perMinuteAvg - without.perMinuteAvg).toBeLessThanOrEqual(4);
  await context.close();
});

/** A task's open comments panel, push up: the thread's `/changes` poll must be off (#2581). */
test("one Tasks tab with a task's comments open, idle", async ({ browser }) => {
  const id = `trt${Date.now().toString(36)}`;
  const title = `traffic ${id}`;
  const context = await openUser(browser, OWNER);
  try {
    await allowHiding(context);
    const meter = new TrafficMeter(context);
    await createTask(await createList(`L ${id}`), title);
    const tab = await openTasksTab(context, "tasks", []);
    meter.name(tab, "tasks-thread");
    await showAllTasks(tab);
    await expect.poll(() => revealTask(tab, title), { timeout: 30_000 }).toBe(true);
    await tab
      .locator(".tasks-list-row")
      .filter({ has: tab.locator(".list-item__title").getByText(title, { exact: true }) })
      .locator(".list-item__button")
      .click();
    await tab.getByRole("region", { name: "Comments" }).waitFor({ timeout: 15_000 });
    await sleep(30_000);
    meter.start();
    await sleep(WINDOW_MS);
    check(meter.report("tasks-thread-open-idle"), {
      lastMinute: BUDGET.idlePerMinute,
      per10s: BUDGET.per10s,
    });
  } finally {
    await context.close();
    await cleanUpCase(id);
  }
});

/**
 * Calendar is the known outlier above the idle budget (#2284): one Calendar
 * tab, nobody touches it. Idle cadence starts after 2 minutes without input,
 * so the window is 5 minutes (`WGW_TRAFFIC_CALENDAR_MINUTES`) and the budget
 * is judged on the last minute.
 */
test("one Calendar tab, untouched", async ({ browser }) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  const tab = await context.newPage();
  meter.name(tab, "calendar");
  await tab.goto("/calendar");
  await tab.locator(".calendar-workspace").waitFor({ timeout: 30_000 });
  await sleep(30_000);
  meter.start();
  await sleep(Number(process.env.WGW_TRAFFIC_CALENDAR_MINUTES ?? "5") * 60_000);
  check(meter.report("calendar-one-tab-idle"), {
    lastMinute: BUDGET.idlePerMinute,
    per10s: BUDGET.per10s,
  });
  await context.close();
});

test("one Docs tab, the user clicks in it every 20 s", async ({ browser }) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  const tab = await context.newPage();
  meter.name(tab, "docs");
  await tab.goto(docsUrlForFile(await seedDoc()));
  await tab.locator(".ProseMirror").waitFor({ timeout: 30_000 });
  await sleep(30_000);
  meter.start();
  const end = Date.now() + WINDOW_MS;
  while (Date.now() < end) {
    await tab.locator(".ProseMirror").click({ position: { x: 5, y: 5 } });
    await sleep(20_000);
  }
  check(meter.report("docs-one-tab-active"), {
    perMinute: BUDGET.activePerMinute,
    per10s: BUDGET.per10s,
  });
  await context.close();
});

test("five apps in five tabs, Docs in front, idle", async ({ browser }) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  await openSuite(context, meter);
  meter.start();
  await sleep(WINDOW_MS);
  check(meter.report("suite-five-tabs-idle"), {
    lastMinute: BUDGET.idlePerMinute,
    per10s: BUDGET.per10s,
  });
  await context.close();
});

test("five apps, the user switches tab every 15 s", async ({ browser }) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  const tabs = await openSuite(context, meter);
  meter.start();
  let front = 0;
  const end = Date.now() + WINDOW_MS;
  while (Date.now() < end) {
    await sleep(15_000);
    const next = (front + 1) % tabs.length;
    await setHidden(tabs[front]!, true);
    await setHidden(tabs[next]!, false);
    front = next;
  }
  check(meter.report("suite-tab-switching"), {
    perMinute: BUDGET.activePerMinute,
    per10s: BUDGET.per10s,
  });
  await context.close();
});

/**
 * The host's log named these two referers: Calendar week (the task overlay's
 * Tasks reads, JMAP since #3170) and Contacts (the push stream). Calendar and Contacts in
 * two tabs, the user switching between them every 15 s.
 */
test("Calendar week and Contacts, the user switches between them every 15 s", async ({
  browser,
}) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  const calendar = await context.newPage();
  meter.name(calendar, "calendar");
  await calendar.goto("/calendar");
  const contacts = await context.newPage();
  meter.name(contacts, "contacts");
  await contacts.goto("/contacts/all");
  await sleep(30_000);
  await setHidden(calendar, true);
  meter.start();
  const tabs = [contacts, calendar];
  let front = 0;
  const end = Date.now() + WINDOW_MS;
  while (Date.now() < end) {
    await sleep(15_000);
    await setHidden(tabs[front]!, true);
    front = 1 - front;
    await setHidden(tabs[front]!, false);
  }
  check(meter.report("calendar-contacts-switching"), {
    perMinute: BUDGET.activePerMinute,
    per10s: BUDGET.per10s,
  });
  await context.close();
});

test("five apps, the connection drops for 60 s and comes back", async ({ browser }) => {
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  await openSuite(context, meter);
  meter.start();
  await sleep(30_000);
  await meter.blockApi();
  await sleep(60_000);
  await meter.unblockApi();
  await sleep(Math.max(60_000, WINDOW_MS - 90_000));
  check(meter.report("suite-connection-drop"), { per10s: BUDGET.per10s });
  await context.close();
});

/**
 * A fresh browser (no offline data, as after an update that resets the cache
 * or on a new device) opens the suite while the Team folder holds 40
 * documents and the address book 2000 contacts. Counts the first minutes,
 * start-up downloads included. The seed is topped up, never removed, so a
 * second run starts from the same book.
 */
test("cold start: a fresh browser opens five apps, 2000 contacts, Team folder with 40 docs", async ({
  browser,
}) => {
  for (let index = 0; index < COLD_DOCS; index += 1) {
    await seedDocAtPath(
      `${E2E_GROUP_ROOT}/traffic-cold-${String(index).padStart(3, "0")}.md`,
      `# Doc ${index}\n\nBody ${index}.\n`,
    );
  }
  const [[, existing]] = await contactsJmap([["ContactCard/query", { accountId: OWNER }, "q"]]);
  const have = ((existing.ids as string[] | undefined) ?? []).length;
  for (let from = have; from < COLD_CONTACTS; from += 40) {
    const size = Math.min(40, COLD_CONTACTS - from);
    await createContactCards(
      Array.from({ length: size }, (_, offset) => {
        const n = from + offset;
        return {
          "@type": "Card",
          version: "1.0",
          addressBookIds: { default: true },
          name: { "@type": "Name", full: `Traffic Contact ${String(n).padStart(4, "0")}` },
          emails: { e1: { address: `traffic-${n}@example.test` } },
        };
      }),
    );
  }
  const context = await openUser(browser, OWNER);
  await allowHiding(context);
  const meter = new TrafficMeter(context);
  meter.start();
  const routes: [string, string][] = [
    ["docs", "/docs"],
    ["calendar", "/calendar"],
    ["contacts", "/contacts/all"],
    ["tasks", "/tasks"],
    ["drive", "/drive"],
  ];
  for (const [tag, route] of routes) {
    const tab = await context.newPage();
    meter.name(tab, tag);
    await tab.goto(route);
    await sleep(3_000);
  }
  await sleep(Math.max(120_000, WINDOW_MS - 15_000));
  check(
    meter.report("suite-cold-start", { contacts: Math.max(have, COLD_CONTACTS), docs: COLD_DOCS }),
    {
      minuteOne: BUDGET.coldMinuteOne,
      after: BUDGET.coldAfterPerMinute,
    },
  );
  await context.close();
});

/** Longest a tree cold start may run before the report is written anyway (minutes). */
const TREE_MAX_MINUTES = Number(process.env.WGW_TRAFFIC_TREE_MAX_MINUTES ?? "30");
/** The first sync is over once no listing request was sent for this long. */
const TREE_QUIET_MS = 90_000;

/**
 * A request that lists files: a JMAP request with `FileNode/query` or `FileShare/query`
 * (Shared with me, a REST route before #3223), the search route Docs home listed through
 * before #2063, and the REST listings.
 */
function isListingRequest(request: Request): boolean {
  const { pathname } = new URL(request.url());
  if (pathname.endsWith("/jmap")) {
    return (
      request.method() === "POST" && /"File(Node|Share)\/query"/.test(request.postData() ?? "")
    );
  }
  return /^\/api\/v1\/(search\/results|files\/(children|starred))$/.test(pathname);
}

/**
 * What one listing request asks for: the keyset walk (`idAfter` / `asOfState`,
 * #2063), a folder listing (`parentId`), another `FileNode/query` filter, or a
 * REST route. Tells the walk apart from the listings a view sends.
 */
function listingKind(request: Request): string {
  const url = new URL(request.url());
  if (!url.pathname.endsWith("/jmap")) return `GET ${url.pathname.replace(/^\/api\/v1/, "")}`;
  type Call = [string, Record<string, unknown>, string];
  let calls: Call[] = [];
  try {
    calls = (JSON.parse(request.postData() ?? "{}") as { methodCalls?: Call[] }).methodCalls ?? [];
  } catch {
    return "POST /jmap (unreadable)";
  }
  const queries = calls.filter(([name]) => name === "FileNode/query").map(([, args]) => args);
  const shareQuery = calls.find(([name]) => name === "FileShare/query");
  if (queries.length === 0 && shareQuery) {
    const shareFilter = (shareQuery[1].filter ?? {}) as Record<string, unknown>;
    return `FileShare/query filter ${Object.keys(shareFilter).sort().join(",") || "none"}`;
  }
  const walk = queries.some((args) =>
    ["idAfter", "#idAfter", "asOfState", "#asOfState"].some((key) => key in args),
  );
  if (walk) return `walk (${queries.length} pages)`;
  const filter = (queries[0]?.filter ?? null) as Record<string, unknown> | null;
  const keys = filter ? Object.keys(filter).sort().join(",") : "none";
  return `FileNode/query filter ${keys} (${queries.length} per request)`;
}

/**
 * #2063: a fresh browser opens one app on a large file tree, alone. Counts the
 * listing requests until the first sync is over (no listing for 90 s). The
 * tree is seeded beside the run (docs/realtime-capacity.md, "Cold start on a
 * large tree"), so the build before and after the change meet the same data.
 */
for (const [app, route] of [
  ["drive", "/drive"],
  ["docs", "/docs"],
] as const) {
  test(`cold start on a large tree: ${app} alone`, async ({ browser }) => {
    test.setTimeout((TREE_MAX_MINUTES + 5) * 60_000);
    const context = await openUser(browser, OWNER);
    const meter = new TrafficMeter(context);
    meter.start();
    const tab = await context.newPage();
    meter.name(tab, app);
    // Only for the end of the run; the meter does the counting.
    let lastListing = Date.now();
    const kinds = new Map<string, number>();
    const groups = new Map<string, number>();
    context.on("request", (request) => {
      if (!isListingRequest(request)) return;
      lastListing = Date.now();
      // The page's own requests; a worker that forwards one sends the same body again.
      if (request.serviceWorker()) return;
      const group = endpointGroup(request);
      groups.set(group, (groups.get(group) ?? 0) + 1);
      const kind = listingKind(request);
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    });
    const startedAt = Date.now();
    await tab.goto(route);
    while (
      Date.now() - lastListing < TREE_QUIET_MS &&
      Date.now() - startedAt < TREE_MAX_MINUTES * 60_000
    ) {
      await sleep(5_000);
    }
    const lastListingSeconds = Math.round((lastListing - startedAt) / 1000);
    const report = meter.report(`tree-cold-start-${app}`, { app, lastListingSeconds });
    const listingGroups = Object.fromEntries(groups);
    const listingKinds = Object.fromEntries(kinds);
    const listingRequests = [...kinds.values()].reduce((sum, count) => sum + count, 0);
    writeReport(`tree-cold-start-${app}`, {
      ...report,
      listingRequests,
      listingKinds,
      listingGroups,
    });
    console.log(`[traffic] tree-cold-start-${app} listings: ${JSON.stringify(listingKinds)}`);
    console.log(
      `[traffic] tree-cold-start-${app}: ${listingRequests} listing requests, the last after ${lastListingSeconds} s`,
    );
    await context.close();
  });
}

/**
 * The cost of one push request with every type (`GET /jmap/events/*`), the
 * request every open browser sends every few seconds. Budget ≤ 25 ms on the
 * reference stack (14 ms for 13 types when measured; the server knows 16 types
 * now). No browser: plain requests in a row, the first one only to learn the
 * `Last-Event-ID`, so each answer is the steady "nothing changed" case that
 * almost every request is. Reported as client-side round trip, which includes
 * a local socket; compare it with the server log, not with a WAN browser.
 */
test("push request with every type: duration", async () => {
  const samples = Number(process.env.WGW_TRAFFIC_PUSH_SAMPLES ?? "200");
  const url = `${API}/api/v1/jmap/events/*/state/0`;
  // The push route allows 60 requests a minute per browser id and 300 per account:
  // a new browser id every 50 requests keeps a fast run under both.
  const auth = `Bearer ${await apiToken(OWNER)}`;
  let headers: Record<string, string> = {};
  const newBrowser = () => {
    headers = { Authorization: auth, "X-WGW-Browser-Id": randomBytes(16).toString("hex") };
  };
  newBrowser();
  const first = await fetch(url, { headers });
  const eventId = /^id: (.+)$/m.exec(await first.text())?.[1] ?? "";
  const startedAt = Date.now();
  const durations: number[] = [];
  for (let n = 0; n < samples + 10; n += 1) {
    if (n > 0 && n % 50 === 0) newBrowser();
    const began = performance.now();
    const res = await fetch(url, { headers: { ...headers, "Last-Event-ID": eventId } });
    await res.text();
    if (!res.ok) throw new Error(`push request answered ${res.status}`);
    if (n >= 10) durations.push(performance.now() - began); // the first 10 warm the caches
  }
  durations.sort((a, b) => a - b);
  const at = (q: number) =>
    +durations[Math.min(durations.length - 1, Math.floor(q * durations.length))]!.toFixed(1);
  const median = at(0.5);
  writeReport("push-request-duration", {
    scenario: "push-request-duration",
    startedAt,
    endedAt: Date.now(),
    samples: durations.length,
    medianMs: median,
    p95Ms: at(0.95),
    maxMs: at(1),
    budgetMs: BUDGET.pushRequestMs,
    learnedEventId: eventId !== "",
  });
  if (ENFORCE && median > BUDGET.pushRequestMs) {
    throw new Error(`push request median ${median} ms is over ${BUDGET.pushRequestMs} ms`);
  }
});

/**
 * Change to visible, per tier and per tab state (#2590, Epic #2525).
 *
 * One user writes a task into a list shared with a second user; the second
 * user's open Tasks tab must show it. The time from the write to the row on
 * screen is measured in six arms, each with the tab state it holds for (the
 * doorbell's latency is only valid for an active, visible tab; an idle tab
 * waits one idle interval, a hidden tab one hidden interval):
 *
 * - tier 0, mesh up, active tab: a peer's `check-now` wakes the doorbell.
 * - tier 1, mesh blocked, active tab: the doorbell alone, writer has a browser.
 * - tier 1, writer without a browser (the API, as MCP does), active tab.
 * - tier 1, idle tab (no input for 2 minutes), writer without a browser.
 * - tier 1, hidden tab, writer without a browser.
 * - tier 2, doorbell blocked, active tab: only the backup poll can find it.
 *
 * Bounds are loose on purpose (a busy machine must not fail the run, bug
 * #2604): the run fails when the *median* is over its bound, or any sample is
 * over three times the bound. The numbers are always printed and written to
 * `test-results/traffic/latency-<tier>-<state>-<writer>-<doorbell>.json`, one file per arm. Eight samples per arm (four for
 * idle and hidden, which wait long), each at a random phase against the
 * doorbell's retry. `WGW_LATENCY_SAMPLES` overrides the eight;
 * `WGW_LATENCY_ENFORCE=0` reports without failing.
 */
type LatencyArm = {
  name: string;
  tier: 0 | 1 | 2;
  state: "active" | "idle" | "hidden";
  mesh: "up" | "blocked";
  writer: "tab" | "api";
  /** The observer's doorbell request is blocked, so only the backup poll is left. */
  doorbell: "open" | "blocked";
  samples: number;
  /** Median bound in ms. */
  medianMs: number;
};

const LATENCY_SAMPLES = Number(process.env.WGW_LATENCY_SAMPLES ?? "8");
const LATENCY_ENFORCE = process.env.WGW_LATENCY_ENFORCE !== "0";
/** The doorbell's own retry per tab state (`event-source-transport.ts`, `shared` profile). */
const PHASE_MS = { active: 3_000, idle: 6_000, hidden: 30_000 };
const IDLE_AFTER_MS = 120_000;
/**
 * Bounds: mesh up 3 s (spec 2525 section 1.1); blocked is one retry plus two
 * paced background slots (2 s each) plus paint, so 10 s; idle adds one idle
 * interval (6 s) over that, hidden one hidden interval (30 s); the backup poll
 * adds its 10 s interval.
 */
const LATENCY_ARMS: LatencyArm[] = [
  {
    name: "tier 0, mesh up, active tab",
    tier: 0,
    state: "active",
    mesh: "up",
    writer: "tab",
    doorbell: "open",
    samples: LATENCY_SAMPLES,
    medianMs: 3_000,
  },
  {
    name: "tier 1, mesh blocked, active tab",
    tier: 1,
    state: "active",
    mesh: "blocked",
    writer: "tab",
    doorbell: "open",
    samples: LATENCY_SAMPLES,
    medianMs: 10_000,
  },
  {
    name: "tier 1, writer without a browser, active tab",
    tier: 1,
    state: "active",
    mesh: "blocked",
    writer: "api",
    doorbell: "open",
    samples: LATENCY_SAMPLES,
    medianMs: 10_000,
  },
  {
    name: "tier 1, idle tab",
    tier: 1,
    state: "idle",
    mesh: "blocked",
    writer: "api",
    doorbell: "open",
    samples: Math.min(4, LATENCY_SAMPLES),
    medianMs: 16_000,
  },
  {
    name: "tier 1, hidden tab",
    tier: 1,
    state: "hidden",
    mesh: "blocked",
    writer: "api",
    doorbell: "open",
    samples: Math.min(4, LATENCY_SAMPLES),
    medianMs: 40_000,
  },
  {
    name: "tier 2, doorbell blocked, active tab",
    tier: 2,
    state: "active",
    mesh: "blocked",
    writer: "api",
    doorbell: "blocked",
    samples: LATENCY_SAMPLES,
    medianMs: 20_000,
  },
];

const medianOf = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

for (const arm of LATENCY_ARMS) {
  test(`change to visible: ${arm.name}`, async ({ browser }) => {
    test.setTimeout(20 * 60_000);
    const id = `lat${arm.tier}${arm.state[0]}${Date.now().toString(36)}`;
    const events: string[] = [];
    const contexts: BrowserContext[] = [];
    const pollStarts: number[] = [];
    const okEventResponses: number[] = [];
    try {
      // The presence mesh links two users who share a Team.
      if (arm.mesh === "up") await ensureTasksTeam();
      const listId = await createList(`L ${id}`);
      await shareList(listId, TEAMMATE, "write");
      const writerContext = await openUser(browser, OWNER);
      const observerContext = await openUser(browser, TEAMMATE);
      contexts.push(writerContext, observerContext);
      await allowHiding(observerContext);
      if (arm.mesh === "up") for (const context of contexts) await context.addInitScript(spyOnMesh);
      if (arm.mesh === "blocked") {
        await observerContext.route("**/api/v1/rooms/p_*/**", (route) => route.abort());
      }
      const doorbellStarts = recordPushRequests(observerContext);
      const connected = pushConnected(observerContext);
      const writer = await openTasksTab(writerContext, "writer", events, OWNER);
      const observer = await openTasksTab(observerContext, "observer", events, TEAMMATE);
      await showAllTasks(observer);
      await connected;
      if (arm.doorbell === "blocked") {
        // An HTTP error is a response, so the tab stays online while the doorbell turns unhealthy.
        await observerContext.route("**/jmap/events/**", (route) =>
          route.fulfill({ status: 500, body: "" }),
        );
        observerContext.on("request", (request) => {
          if (request.serviceWorker()) return;
          if (isTaskChangesPull(request)) pollStarts.push(Date.now());
        });
        observerContext.on("response", (response) => {
          if (/\/jmap\/events\//.test(response.url()) && response.status() === 200)
            okEventResponses.push(Date.now());
        });
        // Two failed rounds turn the doorbell unhealthy; the backup poll starts then.
        await sleep(20_000);
      }
      if (arm.mesh === "up") {
        // The writer knows who shares the list once its first download is cached; both browsers need a channel.
        await expect
          .poll(() => cachedAudience(writer, listId), { timeout: 30_000 })
          .toContain(TEAMMATE);
        await expect.poll(() => meshOpen(writer), { timeout: 60_000 }).toBeGreaterThan(0);
        await expect.poll(() => meshOpen(observer), { timeout: 60_000 }).toBeGreaterThan(0);
      }
      if (arm.state === "idle") await sleep(IDLE_AFTER_MS + 10_000);
      if (arm.state === "hidden") {
        await setHidden(observer, true);
        await sleep(5_000);
      }

      const sampleFrom = doorbellStarts.length;
      const sampleStart = Date.now();
      const pollsFrom = pollStarts.length;
      const ms: number[] = [];
      for (let round = 0; round < arm.samples; round += 1) {
        // A random phase against the doorbell's retry, and past the writer's throttle.
        await sleep(2_500 + Math.round(Math.random() * PHASE_MS[arm.state]));
        // Input keeps an active tab active; an idle or hidden tab gets none.
        if (arm.state === "active") await observer.keyboard.press("Shift");
        const title = `task ${round} ${id}`;
        const start = Date.now();
        if (arm.writer === "tab") await writerCreatesTask(writer, listId, title);
        else await createTask(listId, title);
        const shown = await observer
          .locator(".list-item__title", { hasText: title })
          .waitFor({ state: "visible", timeout: arm.medianMs * 3 + 10_000 })
          .then(
            () => true,
            () => false,
          );
        ms.push(shown ? Date.now() - start : Number.POSITIVE_INFINITY);
      }

      // Tier 0 only counts when the wake really came over the mesh.
      if (arm.mesh === "up") {
        expect(await spyCount(observer, "checkNow"), "check-now messages received").toBeGreaterThan(
          0,
        );
      }
      // Tier 2 only counts when the doorbell really kept failing during the samples.
      if (arm.doorbell === "blocked") {
        expect(
          doorbellStarts.length - sampleFrom,
          "doorbell attempts (all answered with an error) during the samples",
        ).toBeGreaterThan(0);
        expect(
          pollStarts.length - pollsFrom,
          "backup poll requests (Task/changes) during the samples",
        ).toBeGreaterThan(0);
        expect(
          okEventResponses.filter((at) => at >= sampleStart),
          "event-source responses that were 200 during the samples",
        ).toHaveLength(0);
      }
      // Proof of the tab state: the doorbell's own pace in this window (6 s idle, 30 s hidden).
      const starts = doorbellStarts.slice(sampleFrom);
      const gaps = starts.slice(1).map((at, i) => at - starts[i]!);
      const pace = gaps.length > 0 ? medianOf(gaps) : null;
      if (arm.doorbell === "open" && pace !== null) {
        if (arm.state === "idle")
          expect(pace, "doorbell pace of an idle tab").toBeGreaterThan(4_500);
        if (arm.state === "hidden")
          expect(pace, "doorbell pace of a hidden tab").toBeGreaterThan(20_000);
      }
      const median = medianOf(ms);
      const worst = Math.max(...ms);
      const summary = `${arm.name} [tier ${arm.tier}, ${arm.state}]: median ${median} ms, max ${worst} ms, doorbell pace ${pace ?? "n/a"} ms, samples ${ms.join("/")}`;
      test.info().annotations.push({ type: "latency", description: summary });
      console.log(`[latency] ${summary}`);
      writeReport(`latency-${arm.tier}-${arm.state}-${arm.writer}-${arm.doorbell}`, {
        scenario: arm.name,
        tier: arm.tier,
        tabState: arm.state,
        mesh: arm.mesh,
        writer: arm.writer,
        doorbell: arm.doorbell,
        doorbellPaceMs: pace,
        samplesMs: ms,
        medianMs: median,
        maxMs: worst,
        medianBoundMs: arm.medianMs,
        endedAt: Date.now(),
      });
      if (LATENCY_ENFORCE) {
        if (median > arm.medianMs) {
          throw new Error(`${arm.name}: median ${median} ms is over ${arm.medianMs} ms`);
        }
        if (worst > arm.medianMs * 3) {
          throw new Error(`${arm.name}: slowest sample ${worst} ms is over ${arm.medianMs * 3} ms`);
        }
      }
      expect(events.filter((line) => line.includes("page error"))).toEqual([]);
    } finally {
      for (const context of contexts) await context.close().catch(() => undefined);
      await cleanUpCase(id).catch(() => undefined);
    }
  });
}

/**
 * #2520: Calendar with three colleagues ticked, in four states: active (a click every 20 s),
 * idle (the measured window starts after two minutes without input), hidden, and active with a
 * colleague writing an event once a minute. Reports `calendar-availability-<state>`; read
 * `TeamMember/get` and `TeamMember/getAvailability` in `byGroup`. Window per state:
 * `WGW_TRAFFIC_AVAILABILITY_MINUTES` (default 2).
 */
test("Calendar with three colleagues ticked: active, idle, hidden, colleague writing", async ({
  browser,
}) => {
  const minutes = Number(process.env.WGW_TRAFFIC_AVAILABILITY_MINUTES ?? "2");
  test.setTimeout((minutes * 5 + 12) * 60_000);
  const slug = "e2e-availability-traffic";
  const colleagues = ["e2eavail1", "e2eavail2", "e2eavail3"];
  const week = "2033-01-12";
  const jmapAs = async (user: string, using: string[], methodCalls: unknown[]) => {
    const res = await api(user, "POST", "/jmap", {
      using: ["urn:ietf:params:jmap:core", ...using],
      methodCalls,
    });
    return (res.json as { methodResponses: [string, Record<string, unknown>][] }).methodResponses;
  };
  await adminCreateTeam(OWNER, slug, "E2E availability traffic");
  for (const [index, user] of colleagues.entries()) {
    await adminCreateUser(OWNER, {
      username: user,
      password: passwordFor(user),
      displayName: `Avail Mate ${index + 1}`,
      email: `${user}@example.test`,
    });
  }
  for (const user of [OWNER, ...colleagues]) {
    await adminAddTeamMember(OWNER, slug, user);
  }
  for (const user of colleagues)
    await saveCalendarSetting("AvailabilitySettings", { enabled: true }, user);
  const write = async (user: string, title: string) => {
    const [[, calendars]] = await jmapAs(
      user,
      ["urn:ietf:params:jmap:calendars"],
      [["Calendar/get", { accountId: user, ids: null }, "c"]],
    );
    const list = (calendars.list ?? []) as { id: string; isDefault?: boolean }[];
    const calendar = list.find((entry) => entry.isDefault) ?? list[0]!;
    await jmapAs(
      user,
      ["urn:ietf:params:jmap:calendars"],
      [
        [
          "CalendarEvent/set",
          {
            accountId: user,
            create: {
              e: {
                "@type": "Event",
                calendarIds: { [calendar.id]: true },
                title,
                start: `${week}T10:00:00`,
                duration: "PT1H",
                timeZone: "Europe/Amsterdam",
              },
            },
          },
          "s",
        ],
      ],
    );
  };

  const context = await openUser(browser, OWNER);
  try {
    await allowHiding(context);
    const meter = new TrafficMeter(context);
    const tab = await context.newPage();
    meter.name(tab, "calendar");
    await tab.goto(`/calendar/week/${week}`);
    for (const index of [1, 2, 3]) {
      await tab
        .getByRole("checkbox", { name: `Show Avail Mate ${index}'s availability` })
        .click({ timeout: 30_000 });
    }
    await sleep(45_000);

    const measure = async (state: string, activity: () => Promise<void>) => {
      meter.start();
      const end = Date.now() + minutes * 60_000;
      while (Date.now() < end) await activity();
      const report = meter.report(`calendar-availability-${state}`);
      const pull = (name: string) => report.byGroup[`POST /jmap ${name}`]?.total ?? 0;
      console.log(
        `[traffic] calendar-availability-${state}: ${report.perMinuteAvg}/min, ` +
          `TeamMember/get ${pull("TeamMember/get")}, getAvailability ${pull("TeamMember/getAvailability")}`,
      );
    };
    const click = async () => {
      await tab.mouse.click(700, 40);
      await sleep(20_000);
    };
    await measure("active", click);

    let writes = 0;
    await measure("writing", async () => {
      await write(colleagues[writes % 3]!, `traffic-${Date.now()}`);
      writes += 1;
      await click();
      await sleep(40_000);
    });

    // Idle: two minutes without input before the window starts.
    await sleep(125_000);
    await measure("idle", () => sleep(10_000));

    await setHidden(tab, true);
    await sleep(10_000);
    await measure("hidden", () => sleep(10_000));
  } finally {
    await context.close();
    await adminDeleteTeam(OWNER, slug);
  }
});
