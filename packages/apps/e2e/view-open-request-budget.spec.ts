// Each view open sends each read once (live app). A member of a few Teams
// opens Overview, Calendar, Drive, Meet, Docs and Sheets, each in a fresh
// browser, and every API read the page sends until the view settles is
// counted. Two reads are the same when they ask the same thing: the same GET
// path and query, or a JMAP call with the same methods and arguments (call ids
// aside). The 2026-12-28 recording on main sent the JMAP session 5–6 times per
// Calendar open and `/files/starred` 4–5 times per Drive open, because separate
// modules each asked for the same thing. A read that goes out more often than
// its budget fails the test.
//
// Production build only (`WGW_E2E_PRODUCTION_BUILD=1` with the matrix config,
// as the nightly job runs it): the dev server's React StrictMode runs every
// effect twice. The context reports only the page's own requests, not the service worker's
// fetches it answers them with, so a read counts once however it is served.
// `WGW_VIEW_OPEN_REPORT=<file>` writes the count per route and view to that file.
import fs from "node:fs";
import { expect, test, type Browser, type Request } from "./helpers/live-test";
import { openUser, OWNER, passwordFor, sleep } from "./helpers/live-matrix";
import {
  adminCreateTeam,
  adminCreateUser,
  adminUpdateUser,
  alreadyThere,
  ensureAdmin,
} from "./helpers/admin-jmap";

test.skip(
  process.env.WGW_E2E_PRODUCTION_BUILD !== "1",
  "production build only: set WGW_E2E_PRODUCTION_BUILD=1 (playwright.matrix.config.mjs)",
);
test.use({ storageState: { cookies: [], origins: [] } });

const USER = "e2e-view-open";
const TEAMS = ["e2e-view-open-a", "e2e-view-open-b", "e2e-view-open-c"];
/** Settle time after the view shows; the offline copy of each document is paced 3 s apart. */
const SETTLE_MS = 15_000;

type View = {
  name: string;
  path: string;
  ready: (page: import("@playwright/test").Page) => Promise<void>;
};

const VIEWS: View[] = [
  {
    name: "Overview",
    path: "/",
    ready: async (page) => {
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
        timeout: 60_000,
      });
    },
  },
  {
    name: "Calendar",
    path: "/calendar",
    ready: async (page) => {
      await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible({
        timeout: 60_000,
      });
    },
  },
  {
    name: "Drive",
    path: "/drive",
    ready: async (page) => {
      await expect(page.getByText("view-open.md").first()).toBeVisible({ timeout: 60_000 });
    },
  },
  {
    name: "Meet",
    path: "/meet",
    ready: async (page) => {
      await expect(page.getByRole("heading", { name: "Meet", level: 2 })).toBeVisible({
        timeout: 60_000,
      });
    },
  },
  {
    name: "Docs",
    path: "/docs",
    ready: async (page) => {
      await expect(page.getByRole("gridcell", { name: /view-open\.md/ })).toBeVisible({
        timeout: 60_000,
      });
    },
  },
  {
    name: "Sheets",
    path: "/sheets",
    ready: async (page) => {
      await expect(page.getByRole("gridcell", { name: "view-open.ycsv" })).toBeVisible({
        timeout: 60_000,
      });
    },
  },
];

/**
 * Reads a view may send twice: a REST read that a live source loads again when
 * the push stream's first answer arrives. A fresh browser has no push event id
 * yet, so that answer names every type, and a REST answer carries no push
 * state to show it is already current (a JMAP `/get` does, and is not read
 * again). Every other read goes out once per open.
 */
const RELOADED_ON_FIRST_PUSH = new Set([
  "GET /settings/state",
  "GET /notifications",
  // The Overview's recent files and Meet's people directory.
  "GET /search/results",
  "GET /chat/dm-people",
]);

/**
 * The share/rights client reads its own session on purpose: rights never come from the read
 * cache. A view that loads shares (any FileShare call) may read the session once more.
 */
const SESSION = "GET /jmap/session";
const loadsShares = (reads: Read[]) => reads.some(({ route }) => /^JMAP FileShare/.test(route));

/** Polls by design: the room mailboxes, the push stream and the connectivity probe. */
const POLL = /^(GET|POST) \/rooms\/[^/]+\/events$|^GET \/jmap\/events\/|^HEAD \/health$/;

type Read = { route: string; same: string };

/** The route (for the report) and what makes two reads the same; null for writes and polls. */
function readOf(request: Request): Read | null {
  const url = new URL(request.url());
  const at = url.pathname.indexOf("/api/v1/");
  if (at < 0) return null;
  const path = url.pathname.slice(at + "/api/v1".length);
  if (request.method() === "POST" && path === "/jmap") {
    const body = JSON.parse(request.postData() ?? "{}") as {
      using?: string[];
      methodCalls?: [string, Record<string, unknown>, string][];
    };
    const calls = body.methodCalls ?? [];
    if (!calls.every(([name]) => /\/(get|query|changes|queryChanges)$/.test(name))) return null;
    const index = new Map(calls.map(([, , id], i) => [id, `#${i}`]));
    const args = JSON.stringify(
      calls.map(([name, callArgs]) => [name, callArgs]),
      (key, value) =>
        key === "resultOf" && typeof value === "string" ? (index.get(value) ?? value) : value,
    );
    const route = `JMAP ${[...new Set(calls.map(([name]) => name))].join("+")}`;
    return { route, same: `${route} ${JSON.stringify(body.using ?? [])} ${args}` };
  }
  if (request.method() !== "GET" && request.method() !== "HEAD") return null;
  const route = `${request.method()} ${path.replace(/\/[0-9A-Za-z_-]{20,}(?=\/|$)/g, "/:id")}`;
  if (POLL.test(route)) return null;
  return { route, same: `${request.method()} ${path}${url.search}` };
}

test.describe("View open request budget (live app)", () => {
  test.beforeAll(async () => {
    await seed();
  });

  for (const view of VIEWS) {
    test(`${view.name} open sends each read once`, async ({ browser }) => {
      test.setTimeout(150_000);
      const reads = await countOpen(browser, view);
      const byRoute = new Map<string, number>();
      const bySame = new Map<string, { route: string; count: number }>();
      for (const { route, same } of reads) {
        byRoute.set(route, (byRoute.get(route) ?? 0) + 1);
        const seen = bySame.get(same) ?? { route, count: 0 };
        seen.count += 1;
        bySame.set(same, seen);
      }
      const sorted = Object.fromEntries([...byRoute].sort(([a], [b]) => a.localeCompare(b)));
      console.log(`${view.name}: ${JSON.stringify(sorted)}`);
      writeReport(view.name, sorted);
      const extraSession = loadsShares(reads) ? 1 : 0;
      const budget = (route: string) =>
        (RELOADED_ON_FIRST_PUSH.has(route) ? 2 : 1) + (route === SESSION ? extraSession : 0);
      const over = [...bySame]
        .filter(([, { route, count }]) => count > budget(route))
        .map(([same, { count }]) => `${count}× ${same.slice(0, 300)}`);
      expect(over, `${view.name}: reads sent more than once`).toEqual([]);
    });
  }
});

/** A failed test restarts the worker, so each view adds itself to the report file. */
function writeReport(view: string, counts: Record<string, number>): void {
  const out = process.env.WGW_VIEW_OPEN_REPORT;
  if (!out) return;
  const report = fs.existsSync(out)
    ? (JSON.parse(fs.readFileSync(out, "utf8")) as Record<string, unknown>)
    : {};
  report[view] = counts;
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
}

async function countOpen(browser: Browser, view: View): Promise<Read[]> {
  const context = await openUser(browser, USER);
  const reads: Read[] = [];
  context.on("request", (request) => {
    const read = readOf(request);
    if (read) reads.push(read);
  });
  try {
    const page = await context.newPage();
    await page.goto(view.path);
    await view.ready(page);
    await page.waitForLoadState("networkidle", { timeout: 60_000 }).catch(() => undefined);
    await sleep(SETTLE_MS);
  } finally {
    await context.close();
  }
  return reads;
}

async function seed(): Promise<void> {
  for (const team of TEAMS) {
    ensureAdmin(await adminCreateTeam(OWNER, team, team), team, { allowExisting: true });
  }
  const created = await adminCreateUser(OWNER, {
    username: USER,
    password: passwordFor(USER),
    displayName: "View Open",
    email: `${USER}@example.test`,
    teams: TEAMS,
  });
  if (alreadyThere(created)) {
    ensureAdmin(await adminUpdateUser(OWNER, USER, { teams: TEAMS }), "user teams");
  } else {
    ensureAdmin(created, "user");
  }
  // A document, a spreadsheet and a plain file for the Docs, Sheets and Drive lists.
  await putFile(
    `/groups/${TEAMS[0]}/view-open.md`,
    "# View open\n\nBudget check.\n",
    "text/markdown",
  );
  await putFile(`/groups/${TEAMS[0]}/view-open.ycsv`, "a,b\n1,2\n", "text/csv");
}

async function putFile(path: string, body: string, type: string): Promise<void> {
  const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
  const res = await fetch(`${API}/files${path}`, {
    method: "PUT",
    headers: {
      Authorization: `Basic ${Buffer.from(`${USER}:${passwordFor(USER)}`).toString("base64")}`,
      "Content-Type": type,
    },
    body,
  });
  if (!res.ok) throw new Error(`seed ${path}: ${res.status} ${await res.text()}`);
}
