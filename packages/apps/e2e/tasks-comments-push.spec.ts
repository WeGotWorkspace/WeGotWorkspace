// Task comments arrive by push, with the poll as the backup (#2581).
//
// While the push stream is connected, an open task thread pulls its `/changes` on a
// `ThreadEntry` push and does not poll. With push down, the 15 s poll takes over.
import { THREAD_POLL_MS } from "../src/thread-ui/src/use-thread-live";
import { expect, test, type BrowserContext } from "./helpers/live-test";
import { api, chatMessageId } from "./helpers/live-matrix";
import { pushConnected } from "./helpers/mesh-spy";
import {
  cleanUpCase,
  createList,
  createTask,
  openTasksTab,
  openUser,
  OWNER,
  revealTask,
  showAllTasks,
} from "./helpers/tasks-matrix";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("task comments reach an open panel by push, and by the poll when push is down", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const id = `tcp${Date.now().toString(36)}`;
  const title = `thread ${id}`;
  const events: string[] = [];
  let context: BrowserContext | null = null;

  try {
    const listId = await createList(`L ${id}`);
    const task = await createTask(listId, title);
    const base = `/threads/task/${encodeURIComponent(task.id)}/entries`;
    const changesUrl = `/threads/task/${encodeURIComponent(task.id)}/changes`;

    context = await openUser(browser, OWNER);
    const connected = pushConnected(context);
    const tab = await openTasksTab(context, "A", events);
    let changesRequests = 0;
    tab.on("request", (request) => {
      if (request.url().includes(changesUrl)) changesRequests += 1;
    });
    await showAllTasks(tab);
    await expect.poll(() => revealTask(tab, title), { timeout: 30_000 }).toBe(true);
    await tab
      .locator(".tasks-list-row")
      .filter({ has: tab.locator(".list-item__title").getByText(title, { exact: true }) })
      .locator(".list-item__button")
      .click();
    const panel = tab.getByRole("region", { name: "Comments" });
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await connected;

    // No 15 s polling while push is connected: at most the first-push pull.
    const before = changesRequests;
    await tab.waitForTimeout(THREAD_POLL_MS * 2 + 1_000);
    expect(changesRequests - before).toBeLessThanOrEqual(1);

    // A comment from another session arrives well inside one poll interval: only the ring can do that.
    const byPush = `by push ${id}`;
    const first = await api(OWNER, "POST", base, { id: chatMessageId(), body: byPush });
    expect([200, 201], JSON.stringify(first.json)).toContain(first.status);
    await expect(panel.getByText(byPush)).toHaveCount(1, { timeout: 8_000 });

    // Push down: new event-stream requests fail, the hub reports disconnected, and the poll starts.
    // One request can be a late ring pull; a second one shows the poll is running.
    await context.route("**/jmap/events/**", (route) => route.abort());
    const afterPush = changesRequests;
    await expect
      .poll(() => changesRequests, { timeout: 90_000, intervals: [1_000] })
      .toBeGreaterThan(afterPush + 1);

    const byPoll = `by poll ${id}`;
    const second = await api(OWNER, "POST", base, { id: chatMessageId(), body: byPoll });
    expect([200, 201], JSON.stringify(second.json)).toContain(second.status);
    await expect(panel.getByText(byPoll)).toHaveCount(1, { timeout: THREAD_POLL_MS + 5_000 });
  } finally {
    await context?.close();
    await cleanUpCase(id);
  }
});
