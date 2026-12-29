// Tasks inbound sync (live app, #1613). An open Tasks list follows changes
// made elsewhere (another tab, a phone, a CalDAV client) without a reload:
// within one poll while online (push is the main path, #1665; see
// tasks-push.spec.ts), and right after reconnect.
//
// The changes are made through the JMAP API as the same user, which is what
// tab B, a phone or a CalDAV client does from tab A's point of view.
import { expect, test, type Page } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  readTask,
  taskListsOf,
  writeNewTask,
  writeTaskDelete,
  writeTaskPatch,
} from "./helpers/tasks-jmap";
import { revealTask } from "./helpers/tasks-matrix";

const USER = OWNER;

/** Push or, failing that, one poll (10 s) plus the time to re-list and paint. */
const FOLLOW_TIMEOUT_MS = 25_000;

type ServerTask = { id: string; title: string; description?: string | null; etag?: string };

async function defaultTaskListId(): Promise<string> {
  const lists = await taskListsOf(USER);
  const list = lists.find((entry) => entry.isDefault) ?? lists[0];
  if (!list) throw new Error(`No task list for ${USER}`);
  return list.id;
}

async function createTask(taskListId: string, title: string): Promise<ServerTask> {
  const res = await writeNewTask({ taskListIds: { [taskListId]: true }, title }, USER);
  if (res.status !== 201) {
    throw new Error(`Create task failed: ${res.status} ${JSON.stringify(res.json)}`);
  }
  return res.json as ServerTask;
}

async function currentEtag(taskId: string): Promise<string | undefined> {
  return ((await readTask(taskId, USER)).json as ServerTask | null)?.etag;
}

async function readServerTask(taskId: string): Promise<ServerTask | null> {
  const res = await readTask(taskId, USER);
  return res.status === 200 ? (res.json as ServerTask) : null;
}

async function renameTask(taskId: string, title: string): Promise<void> {
  const res = await writeTaskPatch(taskId, { title }, await currentEtag(taskId), USER);
  if (res.status !== 200) throw new Error(`Rename task failed: ${res.status}`);
}

async function deleteTask(taskId: string): Promise<void> {
  const res = await writeTaskDelete(taskId, await currentEtag(taskId), USER);
  if (res.status !== 204 && res.status !== 404) {
    throw new Error(`Delete task failed: ${res.status}`);
  }
}

/** A mounted task title. Long lists mount only rows near the viewport: reveal it first. */
function taskTitle(page: Page, title: string) {
  return page.locator(".tasks-list-row .list-item__title", { hasText: title });
}

async function openTasks(page: Page): Promise<void> {
  await page.goto("/tasks");
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });
}

test.describe("Tasks inbound sync (live app)", () => {
  const created: string[] = [];

  test.afterEach(async () => {
    for (const id of created.splice(0)) await deleteTask(id).catch(() => undefined);
  });

  test("a task deleted and one renamed elsewhere update in an open list without a reload", async ({
    page,
  }) => {
    const stamp = Date.now();
    const listId = await defaultTaskListId();
    const toDelete = await createTask(listId, `e2e-inbound-delete-${stamp}`);
    const toRename = await createTask(listId, `e2e-inbound-rename-${stamp}`);
    created.push(toDelete.id, toRename.id);

    await openTasks(page);
    await expect
      .poll(() => revealTask(page, toDelete.title, false), { timeout: 30_000 })
      .toBe(true);
    await expect.poll(() => revealTask(page, toRename.title, false)).toBe(true);

    const renamed = `e2e-inbound-renamed-${stamp}`;
    await deleteTask(toDelete.id);
    await renameTask(toRename.id, renamed);

    await expect
      .poll(() => revealTask(page, toDelete.title, false), { timeout: FOLLOW_TIMEOUT_MS })
      .toBe(false);
    await expect
      .poll(() => revealTask(page, renamed, false), { timeout: FOLLOW_TIMEOUT_MS })
      .toBe(true);
    await expect.poll(() => revealTask(page, toRename.title, false)).toBe(false);
  });

  test("changes made while the tab was offline show up after reconnect", async ({ page }) => {
    const stamp = Date.now();
    const listId = await defaultTaskListId();
    const toDelete = await createTask(listId, `e2e-inbound-off-delete-${stamp}`);
    const toRename = await createTask(listId, `e2e-inbound-off-rename-${stamp}`);
    created.push(toDelete.id, toRename.id);

    await openTasks(page);
    await expect
      .poll(() => revealTask(page, toDelete.title, false), { timeout: 30_000 })
      .toBe(true);

    await page.context().setOffline(true);
    await expect(page.locator('[data-connectivity="offline"]')).toBeVisible({ timeout: 15_000 });

    const renamed = `e2e-inbound-off-renamed-${stamp}`;
    await deleteTask(toDelete.id);
    await renameTask(toRename.id, renamed);
    // Offline: nothing can arrive, so the old list stays.
    await page.waitForTimeout(2_000);
    await expect.poll(() => revealTask(page, toDelete.title, false)).toBe(true);

    await page.context().setOffline(false);
    await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => revealTask(page, toDelete.title, false), { timeout: FOLLOW_TIMEOUT_MS })
      .toBe(false);
    await expect
      .poll(() => revealTask(page, renamed, false), { timeout: FOLLOW_TIMEOUT_MS })
      .toBe(true);
  });

  test("an open task keeps what was typed when tasks sync in (#1858)", async ({ page }) => {
    const stamp = Date.now();
    const listId = await defaultTaskListId();
    const edited = await createTask(listId, `e2e-draft-edited-${stamp}`);
    const other = await createTask(listId, `e2e-draft-other-${stamp}`);
    created.push(edited.id, other.id);

    await openTasks(page);
    await expect.poll(() => revealTask(page, edited.title, false), { timeout: 30_000 }).toBe(true);
    await taskTitle(page, edited.title).click();
    const detail = page.locator(".tasks-detail-view");
    const notes = detail.getByRole("textbox", { name: "Notes" });
    const name = detail.getByRole("textbox", { name: "Task name" });
    await expect(name).toHaveValue(edited.title);
    // The pane saves the notes by itself after a typing pause.
    const draft = `Typed notes ${stamp}`;
    await notes.fill(draft);

    // Another task changes elsewhere: the list repaints beside the open task.
    const otherRenamed = `e2e-draft-other-renamed-${stamp}`;
    await renameTask(other.id, otherRenamed);
    await expect
      .poll(() => revealTask(page, otherRenamed, false), { timeout: FOLLOW_TIMEOUT_MS })
      .toBe(true);
    await expect(notes).toHaveValue(draft);

    // In a live room (#2208) an outside edit on top of unsaved typing asks
    // which version to keep; once the notes are saved it just follows.
    await expect
      .poll(async () => (await readServerTask(edited.id))?.description ?? "", { timeout: 15_000 })
      .toBe(draft);

    // This task's title changes elsewhere: the title follows, the draft stays.
    const editedRenamed = `e2e-draft-edited-renamed-${stamp}`;
    await renameTask(edited.id, editedRenamed);
    await expect(name).toHaveValue(editedRenamed, { timeout: FOLLOW_TIMEOUT_MS });
    await expect(notes).toHaveValue(draft);

    await expect
      .poll(
        async () => {
          const server = await readServerTask(edited.id);
          return server ? { title: server.title, description: server.description } : null;
        },
        { timeout: 15_000 },
      )
      .toEqual({ title: editedRenamed, description: draft });
  });
});
