// Tag edits on a task made offline and seen from a second tab (#2935).
//
// Tab A adds a tag offline (the chip shows, one `update` is queued), reloads while
// still offline (the chip stays), reconnects (the server holds the tag). Tab B, which
// never reloaded, lists the tag in the sidebar and in its tag view. Renaming the tag
// and pressing Undo puts the old name back on the server and in both tabs.
import { expect, test } from "./helpers/live-test";
import {
  api,
  cleanUpCase,
  createList,
  createTask,
  openTasksTab,
  openUser,
  OWNER,
  tabCache,
  waitForTasks,
} from "./helpers/tasks-matrix";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

// The dev server has no service worker, so a reload needs the page and the session: only the
// Tasks writes are cut at the network, as a flaky connection does (the matrix's `holdRequests`).
const offlineApi = "**/api/v1/tasks/**";

async function serverCategories(taskId: string): Promise<string[]> {
  const res = await api(OWNER, "GET", `/tasks/items/${encodeURIComponent(taskId)}`);
  const categories = (res.json as { categories?: string[] | Record<string, boolean> | null })
    .categories;
  if (!categories) return [];
  return (Array.isArray(categories) ? categories : Object.keys(categories)).sort();
}

test("a tag added offline survives a reload, syncs, and a rename can be undone", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const id = `tgo${Date.now().toString(36)}`;
  const title = `T ${id}`;
  const events: string[] = [];
  const context = await openUser(browser, OWNER);
  const contextB = await openUser(browser, OWNER);
  try {
    const listId = await createList(`L ${id}`);
    const task = await createTask(listId, title);
    const a = await openTasksTab(context, "A", events);
    const b = await openTasksTab(contextB, "B", events);
    const open = async (tab: typeof a) => {
      await tab.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
      await waitForTasks(tab);
      await tab
        .locator(".tasks-list-row")
        .filter({ has: tab.locator(".list-item__title").getByText(title, { exact: true }) })
        .locator(".list-item__button")
        .click();
    };
    await open(a);
    await b.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
    await waitForTasks(b);

    await context.route(offlineApi, (route) =>
      route.request().method() === "GET" ? route.fallback() : route.abort("internetdisconnected"),
    );
    const detail = a.locator(".tasks-detail-view");
    await detail.getByRole("button", { name: "Add tag" }).click();
    await a.keyboard.type("client-a", { delay: 25 });
    await a.keyboard.press("Enter");
    await expect(detail.getByText("client-a", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await tabCache(a, id)).outbox, { message: "one update is queued" })
      .toEqual(["update"]);

    await a.reload();
    await waitForTasks(a);
    await a
      .locator(".tasks-list-row")
      .filter({ has: a.locator(".list-item__title").getByText(title, { exact: true }) })
      .locator(".list-item__button")
      .click();
    await expect(
      a.locator(".tasks-detail-view").getByText("client-a", { exact: true }),
    ).toBeVisible();

    await context.unroute(offlineApi);
    await expect
      .poll(() => serverCategories(task.id), { message: "the server has the tag", timeout: 60_000 })
      .toEqual(["client-a"]);

    // Tab B did not reload: the tag arrives by sync.
    const sidebarTag = (tab: typeof a, name: string) =>
      tab.getByRole("button", { name, exact: true });
    await expect(sidebarTag(b, "client-a").first()).toBeVisible({ timeout: 60_000 });
    await sidebarTag(b, "client-a").first().click();
    await expect(b).toHaveURL(/\/tasks\/tags\/client-a/);
    await expect(b.locator(".list-item__title").getByText(title, { exact: true })).toHaveCount(1);

    // Rename in tab A, then Undo.
    await a.goto("/tasks/tags/client-a");
    await waitForTasks(a);
    await a.getByRole("button", { name: "Edit tag" }).click();
    const dialog = a.getByRole("dialog");
    await dialog.locator("input").fill("client-b");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect
      .poll(() => serverCategories(task.id), { message: "renamed", timeout: 60_000 })
      .toEqual(["client-b"]);
    await a.getByRole("button", { name: "Undo" }).click();
    await expect
      .poll(() => serverCategories(task.id), { message: "undone", timeout: 60_000 })
      .toEqual(["client-a"]);
    await expect.poll(async () => (await tabCache(a, id)).outbox, { timeout: 30_000 }).toEqual([]);
    await expect(sidebarTag(a, "client-a").first()).toBeVisible({ timeout: 60_000 });
    await expect(sidebarTag(b, "client-a").first()).toBeVisible({ timeout: 60_000 });
    await expect(sidebarTag(b, "client-b")).toHaveCount(0, { timeout: 60_000 });
  } finally {
    await context.close().catch(() => undefined);
    await contextB.close().catch(() => undefined);
    await cleanUpCase(id).catch(() => undefined);
  }
});
