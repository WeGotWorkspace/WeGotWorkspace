import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Request } from "@playwright/test";
import { expect, test } from "./helpers/live-test";
import { openUser, OWNER, setTabOffline, sleep, TEAMMATE, type Tab } from "./helpers/live-matrix";
import { assertSet, createTasksJmap, resultOf, tasksJmap } from "./helpers/tasks-jmap";
import { revealTask, tabCache, waitForTasks } from "./helpers/tasks-matrix";
import { endpointGroup } from "./helpers/traffic-meter";

/**
 * What the Tasks app costs the server, per step of one fixed scenario (#3170):
 * requests and response bytes to the API, from the browser's network log.
 * Run it once per build against the same API and data to compare builds:
 * `WGW_TASKS_COUNT_BUILD` names the run, `WGW_APPS_E2E_BASE_URL` picks the app.
 *
 *   pnpm --dir packages/apps exec playwright test --config playwright.traffic.config.mjs \
 *     e2e/tasks-request-count.spec.ts
 *
 * The report lands in `test-results/traffic/tasks-request-count-<build>.json`.
 * The method and the REST-vs-JMAP numbers: .agents/specs/3170-tasks-jmap/measurements.md.
 */

const BUILD = process.env.WGW_TASKS_COUNT_BUILD ?? "this-build";
const IDLE_MS = Number(process.env.WGW_TASKS_COUNT_IDLE_S ?? "120") * 1000;
const OUT = process.env.WGW_TRAFFIC_OUT ?? path.join("test-results", "traffic");
/** Five lists, 100–300 tasks each: 1000 tasks. */
const LIST_SIZES = [100, 150, 200, 250, 300];
const PREFIX = "m3170";

type Line = { requests: number; bytes: number };
type Step = { total: Line; tasks: Line; groups: Record<string, Line> };

/** A request belongs to Tasks when its endpoint or its JMAP methods are Tasks ones. */
const isTasks = (group: string) =>
  /\/tasks\b|Task(List)?\/|\/jmap\/session/.test(group) && !/^GET \/jmap\/events/.test(group);

/**
 * Counts what reaches the API: the service worker's own fetches, and page
 * requests the worker did not answer (as `TrafficMeter` does), with their
 * response body bytes.
 */
class StepMeter {
  private hits: { group: string; bytes: number }[] = [];
  private on = false;

  constructor(context: BrowserContext) {
    const add = async (request: Request) => {
      if (!this.on || !new URL(request.url()).pathname.startsWith("/api/")) return;
      if (!request.serviceWorker()) {
        const response = await request.response().catch(() => null);
        if (response?.fromServiceWorker()) return;
      }
      const sizes = await request.sizes().catch(() => null);
      this.hits.push({ group: endpointGroup(request), bytes: sizes?.responseBodySize ?? 0 });
    };
    context.on("requestfinished", (request) => void add(request));
    // A long poll or stream cut off still reached the server.
    context.on("requestfailed", (request) => void add(request));
  }

  start(): void {
    this.hits = [];
    this.on = true;
  }

  /** Stops counting and sums what was counted since `start`. */
  async stop(): Promise<Step> {
    await sleep(500);
    this.on = false;
    const step: Step = { total: line(), tasks: line(), groups: {} };
    for (const hit of this.hits) {
      bump(step.total, hit.bytes);
      if (isTasks(hit.group)) bump(step.tasks, hit.bytes);
      bump((step.groups[hit.group] ??= line()), hit.bytes);
    }
    return step;
  }
}

const line = (): Line => ({ requests: 0, bytes: 0 });
const bump = (target: Line, bytes: number) => {
  target.requests += 1;
  target.bytes += bytes;
};

/** Drops the lists of an earlier run and seeds the five lists afresh, the same each time. */
async function seed(): Promise<{ listIds: string[]; firstTask: string }> {
  const lists = resultOf(
    await tasksJmap([["TaskList/get", { accountId: OWNER, ids: null }, "g"]]),
    "g",
  ).list as { id: string; name: string }[];
  const old = lists.filter((list) => list.name.startsWith(`${PREFIX} `)).map((list) => list.id);
  if (old.length > 0) {
    const destroyed = resultOf(
      await tasksJmap([
        ["TaskList/set", { accountId: OWNER, destroy: old, onDestroyRemoveTasks: true }, "d"],
      ]),
      "d",
    );
    assertSet(destroyed, "drop old measurement lists");
  }
  const create: Record<string, unknown> = {};
  LIST_SIZES.forEach((_, index) => {
    create[`l${index}`] = { name: `${PREFIX} list ${index + 1}` };
  });
  const made = resultOf(
    await tasksJmap([["TaskList/set", { accountId: OWNER, create }, "c"]]),
    "c",
  );
  assertSet(made, "create measurement lists");
  const listIds = LIST_SIZES.map((_, index) => made.created![`l${index}`]!.id);
  let firstTask = "";
  for (const [index, size] of LIST_SIZES.entries()) {
    const tasks = Array.from({ length: size }, (_, n) => ({
      title: `${PREFIX} L${index + 1} task ${String(n + 1).padStart(3, "0")}`,
      description: n % 3 === 0 ? "Some notes to carry, as real tasks do." : "",
      priority: n % 4 === 0 ? 1 : 0,
      ...(n % 5 === 0 ? { due: "2027-01-15T09:00:00" } : {}),
    }));
    const ids = await createTasksJmap(listIds[index]!, tasks);
    if (index === 0) firstTask = ids[0]!;
  }
  // The teammate may write list 1, so "another user changes one task" is real.
  const shared = resultOf(
    await tasksJmap([
      [
        "TaskList/set",
        {
          accountId: OWNER,
          update: {
            [listIds[0]!]: {
              [`shareWith/${TEAMMATE.replace(/~/g, "~0").replace(/\//g, "~1")}`]: {
                mayReadItems: true,
                mayWriteAll: true,
                mayWriteOwn: true,
                mayUpdatePrivate: true,
                mayRSVP: true,
                mayDelete: false,
                mayShare: false,
              },
            },
          },
        },
        "u",
      ],
    ]),
    "u",
  );
  assertSet(shared, "share list 1");
  return { listIds, firstTask };
}

/** How many Tasks writes still wait in the tab's outbox. */
async function queuedWrites(tab: Tab): Promise<number> {
  return (await tabCache(tab, PREFIX)).outbox.length;
}

test.use({ storageState: { cookies: [], origins: [] } });

test("Tasks: requests and bytes per step (#3170)", async ({ browser }) => {
  const { firstTask } = await seed();
  const account = resultOf(
    await tasksJmap([
      ["TaskList/get", { accountId: OWNER, ids: null, properties: ["id"] }, "l"],
      ["Task/query", { accountId: OWNER, calculateTotal: true, limit: 1 }, "q"],
    ]),
    "q",
  );
  const context = await openUser(browser, OWNER);
  const meter = new StepMeter(context);
  const steps: Record<string, Step> = {};

  // 1. Cold open: an empty cache, Tasks opened and painted, then settled.
  meter.start();
  const tab = (await context.newPage()) as Tab;
  tab.tag = "owner";
  tab.user = OWNER;
  await tab.goto("/tasks");
  await waitForTasks(tab);
  await tab
    .getByRole("region", { name: "Lists" })
    .getByRole("button", { name: `${PREFIX} list 1` })
    .click();
  await expect.poll(() => revealTask(tab, `${PREFIX} L1 task 001`), { timeout: 60_000 }).toBe(true);
  await sleep(15_000);
  steps["1 cold open"] = await meter.stop();

  // 2. Another user changes one task; the open tab syncs it in.
  await sleep(5_000);
  meter.start();
  const renamed = `${PREFIX} L1 task 001 renamed by ${TEAMMATE}`;
  const changed = resultOf(
    await tasksJmap(
      [["Task/set", { accountId: TEAMMATE, update: { [firstTask]: { title: renamed } } }, "u"]],
      TEAMMATE,
    ),
    "u",
  );
  assertSet(changed, "teammate renames a task");
  await expect.poll(() => revealTask(tab, renamed), { timeout: 60_000 }).toBe(true);
  await sleep(10_000);
  steps["2 remote change"] = await meter.stop();

  // 3. Ten edits offline (ticked done), then back online until the outbox is empty.
  await setTabOffline(tab, true);
  await sleep(1_000);
  for (let n = 0; n < 10; n += 1) {
    const title = `${PREFIX} L1 task ${String(n + 2).padStart(3, "0")}`;
    await expect.poll(() => revealTask(tab, title), { timeout: 15_000 }).toBe(true);
    await tab
      .locator(".tasks-list-row", { hasText: title })
      .getByRole("checkbox", { name: "Mark complete" })
      .click();
    await sleep(400);
  }
  await expect.poll(() => queuedWrites(tab), { timeout: 15_000 }).toBeGreaterThanOrEqual(10);
  meter.start();
  await setTabOffline(tab, false);
  await expect.poll(() => queuedWrites(tab), { timeout: 90_000 }).toBe(0);
  await sleep(10_000);
  steps["3 ten offline edits"] = await meter.stop();

  // 4. Idle with the app open.
  meter.start();
  await sleep(IDLE_MS);
  steps[`4 idle ${IDLE_MS / 1000}s`] = await meter.stop();

  const report = {
    build: BUILD,
    app: tab.url().replace(/\/tasks.*$/, ""),
    accountTasks: account.total,
    seeded: LIST_SIZES,
    steps,
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(
    path.join(OUT, `tasks-request-count-${BUILD}.json`),
    JSON.stringify(report, null, 2),
  );
  for (const [name, step] of Object.entries(steps)) {
    console.log(
      `[tasks-count] ${BUILD} ${name}: all ${step.total.requests} req / ${step.total.bytes} B; ` +
        `tasks ${step.tasks.requests} req / ${step.tasks.bytes} B`,
    );
    for (const [group, hit] of Object.entries(step.groups).sort(
      (a, b) => b[1].requests - a[1].requests,
    )) {
      console.log(`[tasks-count]     ${hit.requests}× ${hit.bytes} B  ${group}`);
    }
  }
  await context.close();
});
