// Subtasks end to end (#1415, live app and API): a subtask is nested under its
// parent, one created offline survives a reload, and a second tab sees the same.
import { expect, test, type Page } from "./helpers/live-test";
import {
  cleanUpCase,
  createList,
  openTasksTab,
  openUser,
  OWNER,
  tabCache,
  waitForTasks,
} from "./helpers/tasks-matrix";
import { JMAP_ROUTE, taskCreatesIn } from "./helpers/tasks-jmap";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const row = (tab: Page, title: string) =>
  tab.locator(".tasks-list-row").filter({
    has: tab.locator(".list-item__title").getByText(title, { exact: true }),
  });

async function openTask(tab: Page, title: string) {
  await row(tab, title).locator(".list-item__button").click();
  return tab.locator(".tasks-detail-view");
}

test("subtasks nest under their parent, survive an offline create and a reload, and show in a second tab", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const id = `sub${Date.now().toString(36)}`;
  const parent = `P ${id}`;
  const first = `S1 ${id}`;
  const second = `S2 ${id}`;
  const events: string[] = [];
  const context = await openUser(browser, OWNER);
  try {
    const listId = await createList(`L ${id}`);
    const tab = await openTasksTab(context, "A", events);
    await tab.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
    await waitForTasks(tab);

    const field = tab.getByRole("textbox", { name: "Quick add task" });
    await field.fill(parent);
    await field.press("Enter");
    await expect(row(tab, parent)).toHaveCount(1);
    await expect
      .poll(async () => (await tabCache(tab, id)).outbox, { message: "the parent is stored" })
      .toEqual([]);
    await tab.waitForTimeout(1_000);

    let detail = await openTask(tab, parent);
    const addInput = detail.getByRole("textbox", { name: "Add a subtask" });
    await addInput.fill(first);
    await addInput.press("Enter");
    const section = detail.locator(".tasks-subtasks");
    await expect(section.getByRole("button", { name: `Open ${first}` })).toHaveCount(1);
    await expect(row(tab, first)).toHaveCount(0);
    await expect(row(tab, parent)).toContainText("0/1");

    // A second subtask while the create cannot reach the server.
    // The create is a `Task/set` over JMAP (#3170); everything else goes through.
    const blocked = JMAP_ROUTE;
    await context.route(blocked, (route) =>
      taskCreatesIn(route.request()).length > 0 ? route.abort("failed") : route.fallback(),
    );
    await addInput.fill(second);
    await addInput.press("Enter");
    await expect
      .poll(async () => (await tabCache(tab, id)).outbox, { message: "the create is queued" })
      .toEqual(["create"]);
    await context.unroute(blocked);

    await tab.reload();
    await waitForTasks(tab);
    await expect(row(tab, parent)).toHaveCount(1);
    await expect(row(tab, first)).toHaveCount(0);
    await expect(row(tab, second)).toHaveCount(0);
    await expect(row(tab, parent)).toContainText("0/2");
    await expect
      .poll(async () => (await tabCache(tab, id)).outbox, { message: "the outbox is flushed" })
      .toEqual([]);
    await tab.waitForTimeout(1_000);

    detail = await openTask(tab, parent);
    await detail.getByRole("checkbox", { name: `Mark complete: ${first}` }).click();
    await expect(row(tab, parent)).toContainText("1/2");
    await expect(detail.getByRole("checkbox", { name: `Mark incomplete: ${first}` })).toBeVisible();
    await expect(detail.getByRole("checkbox", { name: `Mark complete: ${second}` })).toBeVisible();
    await expect
      .poll(async () => (await tabCache(tab, id)).outbox, { message: "the tick is stored" })
      .toEqual([]);

    const other = await openTasksTab(context, "B", events);
    await other.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
    await waitForTasks(other);
    await expect(row(other, parent)).toContainText("1/2");
    await expect(row(other, first)).toHaveCount(0);
    await expect(row(other, second)).toHaveCount(0);
    const otherDetail = await openTask(other, parent);
    await otherDetail.getByRole("button", { name: `Open ${second}` }).click();
    await expect(otherDetail.getByRole("button", { name: `Open parent: ${parent}` })).toBeVisible();
  } finally {
    await context.close().catch(() => undefined);
    await cleanUpCase(id).catch(() => undefined);
  }
});
