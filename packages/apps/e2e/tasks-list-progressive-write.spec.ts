// A cold open of a list paints it before the other lists have loaded (#3271). Writes
// made while the rest loads (here: from outside the tab, which moves the account's
// Task/query state) must not restart the load or replace the list with the error
// screen, and must show once the load ends and after a reload.
import { expect, resetApiBudgetAfterSetup, test } from "./helpers/live-test";
import { apiToken, OWNER } from "./helpers/live-matrix";
import { JMAP_ROUTE, jmapCallsIn } from "./helpers/tasks-jmap";
import {
  createList,
  createTask,
  deleteList,
  deleteTask,
  patchTask,
  revealTask,
  serverState,
  serverTask,
  showAllTasks,
  waitForTasks,
} from "./helpers/tasks-matrix";
import type { Tab } from "./helpers/live-matrix";

const RUN = Date.now().toString(36);
const LIST_A = `Progressive A ${RUN}`;
const LIST_B = `Progressive B ${RUN}`;
const TASK_COUNT = 1100;
const HOLD_MS = 6_000;

function importIcs(): string {
  const todos = Array.from({ length: TASK_COUNT }, (_, i) => {
    const n = String(i + 1).padStart(4, "0");
    return `BEGIN:VTODO\r\nUID:prog-${RUN}-${n}\r\nSUMMARY:${LIST_A} ${n}\r\nEND:VTODO\r\n`;
  });
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//e2e//EN\r\n${todos.join("")}END:VCALENDAR\r\n`;
}

test.describe("Tasks progressive load with writes", () => {
  test("a write while the other lists load neither restarts the load nor errors", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const listA = await createList(LIST_A);
    const listB = await createList(LIST_B);
    try {
      const res = await fetch(
        `${process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080"}/api/v1/tasks/items/import?taskListId=${encodeURIComponent(listA)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "text/calendar",
            Authorization: `Bearer ${await apiToken(OWNER)}`,
          },
          body: importIcs(),
        },
      );
      expect(res.status).toBe(201);
      const inB = await createTask(listB, `in B ${RUN}`);
      const inA = await createTask(listA, `in A ${RUN}`);
      resetApiBudgetAfterSetup();

      // The queries of list B answer late, so the window for the writes is wide.
      await page.route(JMAP_ROUTE, async (route) => {
        const holdsB = jmapCallsIn(route.request()).some(
          ([name, args]) =>
            name === "Task/query" &&
            (args.filter as { inTaskList?: string } | undefined)?.inTaskList === listB,
        );
        if (holdsB) await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
        await route.continue();
      });

      await page.goto(`/tasks/lists/${encodeURIComponent(listA)}`);
      await waitForTasks(page as Tab);
      const rows = page.locator(".tasks-list-panel__list[data-workspace-list-rows]");
      await expect(rows).toBeVisible();
      const refresh = page.getByRole("button", { name: "Refresh", exact: true });
      // The refresh control is disabled while the rest loads: the writes below land inside it.
      await expect(refresh).toBeDisabled();

      // A reload in the middle of the load paints the opened list again.
      await page.reload();
      await waitForTasks(page as Tab);
      await expect(rows).toBeVisible();
      await expect(refresh).toBeDisabled();

      // Complete a task of list A in this tab while the rest loads.
      const ticked = `${LIST_A} 0001`;
      const tickedRow = page.locator(".tasks-list-row").filter({
        has: page.locator(".list-item__title").getByText(ticked, { exact: true }),
      });
      await tickedRow.getByRole("checkbox", { name: "Mark complete" }).click();
      // Completed tasks are hidden by default.
      await expect(tickedRow).toHaveCount(0);

      const renamedB = `B renamed ${RUN}`;
      const renamedA = `A renamed ${RUN}`;
      expect((await patchTask(inB.id, { title: renamedB })).status).toBe(200);
      expect((await patchTask(inA.id, { title: renamedA })).status).toBe(200);
      // The writes landed while the rest was still loading.
      await expect(refresh).toBeDisabled();

      await expect(rows).toHaveAttribute("data-workspace-list-rows", String(TASK_COUNT), {
        timeout: 90_000,
      });
      await expect(page.getByText(renamedA, { exact: true })).toBeVisible({ timeout: 30_000 });
      const tickedId = (await serverState(RUN)).tasks.find((t) => t.title === ticked)?.id;
      expect(tickedId, "the ticked task exists on the server").toBeTruthy();
      await expect
        .poll(async () => (await serverTask(tickedId as string))?.status, { timeout: 30_000 })
        .toBe("completed");

      await showAllTasks(page as Tab);
      await expect.poll(() => revealTask(page, renamedB, false), { timeout: 30_000 }).toBe(true);
      // It stays completed, so the default view keeps hiding it.
      expect(await revealTask(page, ticked)).toBe(false);

      await page.unroute(JMAP_ROUTE);
      await page.reload();
      await showAllTasks(page as Tab);
      await expect.poll(() => revealTask(page, renamedB, false), { timeout: 30_000 }).toBe(true);
      await expect.poll(() => revealTask(page, renamedA, false), { timeout: 30_000 }).toBe(true);
      // It stays completed, so the default view keeps hiding it.
      expect(await revealTask(page, ticked)).toBe(false);
    } finally {
      await deleteList(listA);
      await deleteList(listB);
    }
  });

  test("the inbox alias route reads the Inbox first, also after a reload mid-load", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const inbox = "tasks-inbox"; // INBOX_TASK_LIST_URI: what `/tasks/lists/inbox` opens
    const other = await createList(`Progressive C ${RUN}`);
    const inInbox = await createTask(inbox, `in Inbox ${RUN}`);
    try {
      await createTask(other, `in C ${RUN}`);
      resetApiBudgetAfterSetup();

      // The first Task/query of each load, and the other list's queries answer late.
      const firstQueries: (string | undefined)[] = [];
      await page.route(JMAP_ROUTE, async (route) => {
        const calls = jmapCallsIn(route.request());
        const queried = calls
          .filter(([name]) => name === "Task/query")
          .map(([, args]) => (args.filter as { inTaskList?: string } | undefined)?.inTaskList);
        if (calls.some(([name]) => name === "TaskList/get") && queried.length > 0) {
          firstQueries.push(queried[0]);
        }
        if (queried.includes(other)) await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
        await route.continue();
      });

      const refresh = page.getByRole("button", { name: "Refresh", exact: true });
      const inboxRow = page.getByText(`in Inbox ${RUN}`, { exact: true });
      await page.goto("/tasks/lists/inbox");
      await waitForTasks(page as Tab);
      await expect(inboxRow).toBeVisible();
      await expect(refresh).toBeDisabled();

      await page.reload();
      await waitForTasks(page as Tab);
      await expect(inboxRow).toBeVisible();
      await expect(refresh).toBeDisabled();

      expect(firstQueries.slice(0, 2)).toEqual([inbox, inbox]);
      await expect(refresh).toBeEnabled({ timeout: 60_000 });
    } finally {
      await deleteTask(inInbox.id);
      await deleteList(other);
    }
  });
});
