// Tags on tasks across a lost connection and two tabs (live app and API, #2935).
//
// Tab A tags a task while its write cannot reach the server (the request fails at the
// network, as on a flaky connection), reloads with the write still queued, then gets its
// connection back. The server ends up with the tag, and tab B (same account, its own
// browser cache, never reloaded) lists it in its sidebar and finds the task under it.
// Tab A then renames the tag and presses Undo: the server and both tabs keep the old tag.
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
  type Tab,
} from "./helpers/tasks-matrix";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** Letters only, so the tag follows the a–z and hyphen rule. */
function caseId(): string {
  return Array.from({ length: 6 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join("");
}

async function serverCategories(taskId: string): Promise<string[]> {
  const res = await api(OWNER, "GET", `/tasks/items/${encodeURIComponent(taskId)}`);
  return [...((res.json as { categories?: string[] }).categories ?? [])].sort();
}

function sidebarTag(tab: Tab, tag: string) {
  return tab.getByRole("region", { name: "Tags" }).getByRole("button", { name: tag, exact: true });
}

/** Open the task in the list's view, in the detail pane. */
async function openTask(tab: Tab, listId: string, title: string) {
  await tab.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
  await waitForTasks(tab);
  await tab
    .locator(".tasks-list-row")
    .filter({ has: tab.locator(".list-item__title").getByText(title, { exact: true }) })
    .locator(".list-item__button")
    .click();
  const detail = tab.locator(".tasks-detail-view");
  await expect(detail.getByRole("textbox", { name: "Task name" })).toHaveValue(title);
  return detail;
}

test("a tag added while the write is held survives a reload, lands, and reaches a second tab; rename + undo keeps it", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const id = caseId();
  const title = `T ${id}`;
  const tag = `tag-${id}`;
  const renamed = `renamed-${id}`;
  const events: string[] = [];
  const contextA = await openUser(browser, OWNER);
  const contextB = await openUser(browser, OWNER);
  try {
    const listId = await createList(`L ${id}`);
    const task = await createTask(listId, title);
    const a = await openTasksTab(contextA, "A", events);
    const b = await openTasksTab(contextB, "B", events);

    // Tab A: the task's writes (a JMAP `Task/set` update of it) fail at the network,
    // so the tag stays queued.
    const held = "**/api/v1/jmap";
    await contextA.route(held, async (route) => {
      const sent = JSON.parse(route.request().postData() ?? "{}") as {
        methodCalls?: [string, { update?: Record<string, unknown> }, string][];
      };
      const updates = (sent.methodCalls ?? []).some(
        ([name, args]) => name === "Task/set" && task.id in (args.update ?? {}),
      );
      if (updates) await route.abort("internetdisconnected");
      else await route.fallback();
    });
    const detail = await openTask(a, listId, title);
    await detail.getByRole("button", { name: "Add tag" }).click();
    await a.keyboard.type(tag);
    await a.keyboard.press("Enter");
    await expect(detail.locator(".tag").getByText(tag, { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await tabCache(a, id)).outbox, { message: "the tag edit is queued" })
      .toEqual(expect.arrayContaining([expect.stringMatching(/^update/)]));
    expect(await serverCategories(task.id), "not on the server yet").toEqual([]);

    // A reload with the write still held: the chip comes back from the queue.
    await a.reload();
    await waitForTasks(a);
    const reopened = await openTask(a, listId, title);
    await expect(reopened.locator(".tag").getByText(tag, { exact: true })).toBeVisible();

    // The connection is back: the queued write lands.
    await contextA.unroute(held);
    await expect
      .poll(() => serverCategories(task.id), { message: "the server has the tag", timeout: 60_000 })
      .toEqual([tag]);
    await expect.poll(async () => (await tabCache(a, id)).outbox, { timeout: 30_000 }).toEqual([]);

    // Tab B, never reloaded: the sidebar lists the tag, and its view lists the task.
    await expect(sidebarTag(b, tag)).toBeVisible({ timeout: 60_000 });
    await sidebarTag(b, tag).click();
    await expect(b).toHaveURL(new RegExp(`/tasks/tags/${tag}$`));
    await expect(b.locator(".list-item__title").getByText(title, { exact: true })).toBeVisible();

    // Tab A: rename the tag from its view, then Undo from the toast.
    await sidebarTag(a, tag).click();
    await expect(a).toHaveURL(new RegExp(`/tasks/tags/${tag}$`));
    await a.getByRole("button", { name: "Edit tag" }).click();
    const name = a.getByRole("textbox", { name: "Tag name" });
    await name.fill(renamed);
    await a.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(a).toHaveURL(new RegExp(`/tasks/tags/${renamed}$`));
    await a.getByRole("button", { name: "Undo" }).click();
    await expect(a).toHaveURL(new RegExp(`/tasks/tags/${tag}$`));

    // Settled: the server and both tabs hold the old tag, not the new one.
    await expect
      .poll(() => serverCategories(task.id), {
        message: "the server is back on the old tag",
        timeout: 60_000,
      })
      .toEqual([tag]);
    await expect.poll(async () => (await tabCache(a, id)).outbox, { timeout: 30_000 }).toEqual([]);
    for (const tab of [a, b]) {
      await expect(sidebarTag(tab, tag), `${tab.tag} lists the old tag`).toBeVisible({
        timeout: 60_000,
      });
      await expect(sidebarTag(tab, renamed), `${tab.tag} has no renamed tag`).toHaveCount(0, {
        timeout: 60_000,
      });
    }
    await expect(b.locator(".list-item__title").getByText(title, { exact: true })).toBeVisible();
    expect(events.filter((event) => /page error/.test(event))).toEqual([]);
  } finally {
    await contextA.close().catch(() => undefined);
    await contextB.close().catch(() => undefined);
    await cleanUpCase(id).catch(() => undefined);
  }
});
