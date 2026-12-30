// A reload with a queued create, while the stored list state still equals the
// server's (live app and API, #2284).
//
// The first send never reaches the server, so the page load takes the short
// path (nothing changed: no list, no task) and flushes the outbox. The task
// the page then shows must carry the id the flush stored, or a rename made
// right after the reload would target an id that no longer exists.
import { expect, test } from "./helpers/live-test";
import {
  cleanUpCase,
  createList,
  openTasksTab,
  openUser,
  OWNER,
  serverState,
  tabCache,
  waitForTasks,
} from "./helpers/tasks-matrix";
import { JMAP_ROUTE, taskCreatesIn } from "./helpers/tasks-jmap";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a task queued before a reload is shown under its server id and can be renamed", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const id = `rlq${Date.now().toString(36)}`;
  const title = `T ${id}`;
  const renamed = `R ${id}`;
  const events: string[] = [];
  const context = await openUser(browser, OWNER);
  try {
    const listId = await createList(`L ${id}`);
    const tab = await openTasksTab(context, "A", events);
    await tab.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
    await waitForTasks(tab);

    // The create is a `Task/set` over JMAP (#3170); everything else goes through.
    const blocked = JMAP_ROUTE;
    await context.route(blocked, (route) =>
      taskCreatesIn(route.request()).length > 0 ? route.abort("failed") : route.fallback(),
    );
    const field = tab.getByRole("textbox", { name: "Quick add task" });
    await field.fill(title);
    await field.press("Enter");
    await expect
      .poll(async () => (await tabCache(tab, id)).outbox, { message: "the create is queued" })
      .toEqual(["create"]);
    await context.unroute(blocked);

    await tab.reload();
    await waitForTasks(tab);
    const rows = tab.locator(".list-item__title").getByText(title, { exact: true });
    await expect(rows).toHaveCount(1);
    // The page load flushes the create; the list then holds the id the server gave.
    await expect
      .poll(
        async () => {
          const cache = await tabCache(tab, id);
          return {
            outbox: cache.outbox,
            local: cache.tasks.some((t) => t.id.startsWith("local-")),
          };
        },
        { message: "the create is flushed" },
      )
      .toEqual({ outbox: [], local: false });
    await tab.waitForTimeout(1_000);

    await tab
      .locator(".tasks-list-row")
      .filter({ has: rows })
      .locator(".list-item__button")
      .click();
    const detail = tab.locator(".tasks-detail-view");
    await detail.getByRole("textbox", { name: "Task name" }).fill(renamed);

    await expect
      .poll(
        async () => {
          const stored = (await serverState(id)).tasks;
          return {
            titles: stored.map((task) => task.title),
            outbox: (await tabCache(tab, id)).outbox,
          };
        },
        { message: "one task with the new title, outbox empty", timeout: 30_000 },
      )
      .toEqual({ titles: [renamed], outbox: [] });

    await tab.reload();
    await waitForTasks(tab);
    await expect(tab.locator(".list-item__title").getByText(renamed, { exact: true })).toHaveCount(
      1,
    );
    await expect(tab.locator(".list-item__title").getByText(title, { exact: true })).toHaveCount(0);
  } finally {
    await context.close().catch(() => undefined);
    await cleanUpCase(id).catch(() => undefined);
  }
});
