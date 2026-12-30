// A cold open of a list in storage mode `off` (#3271): the inbound pull does nothing then,
// so an edit made while the other lists load must win over the snapshot that was read
// before it. A completion and a create made during the load are still there after it.
import { expect, resetApiBudgetAfterSetup, test } from "./helpers/live-test";
import { JMAP_ROUTE, jmapCallsIn } from "./helpers/tasks-jmap";
import {
  createList,
  createTask,
  deleteList,
  serverState,
  serverTask,
  waitForTasks,
} from "./helpers/tasks-matrix";
import type { Tab } from "./helpers/live-matrix";

const RUN = Date.now().toString(36);
const LIST_A = `Progressive off A ${RUN}`;
const LIST_B = `Progressive off B ${RUN}`;
const HOLD_MS = 10_000;
const POLICY = { version: 1, profile: "own", modes: { tasks: "off" }, budgets: {} };

test.describe("Tasks progressive load in storage mode off", () => {
  test("a completion and a create made during the load survive it", async ({ browser }) => {
    test.setTimeout(180_000);
    const listA = await createList(LIST_A);
    const listB = await createList(LIST_B);
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((policy) => {
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const page = await context.newPage();
    try {
      const ticked = `${LIST_A} ticked`;
      const added = `${LIST_A} added`;
      await createTask(listA, ticked);
      await createTask(listA, `${LIST_A} other`);
      await createTask(listB, `${LIST_B} task`);
      resetApiBudgetAfterSetup();

      // The queries of list B answer late, so the window for the edits is wide.
      // The re-read after the first load has no list filter: the server answers it at once,
      // and the answer reaches the page late, after the edit made meanwhile.
      let rereads = 0;
      await page.route(JMAP_ROUTE, async (route) => {
        const queries = jmapCallsIn(route.request()).filter(([name]) => name === "Task/query");
        const inList = (args: Record<string, unknown>) =>
          (args.filter as { inTaskList?: string } | undefined)?.inTaskList;
        const holdsB = queries.some(([, args]) => inList(args) === listB);
        const isReread = queries.some(([, args]) => inList(args) === undefined);
        if (isReread) {
          rereads += 1;
          const response = await route.fetch();
          await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
          await route.fulfill({ response });
          return;
        }
        if (holdsB) await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
        await route.continue();
      });

      await page.goto(`/tasks/lists/${encodeURIComponent(listA)}`);
      await waitForTasks(page as Tab);
      const refresh = page.getByRole("button", { name: "Refresh", exact: true });
      // The load is still running: the edits below land inside it.
      await expect(refresh).toBeDisabled();

      const tickedRow = page.locator(".tasks-list-row").filter({
        has: page.locator(".list-item__title").getByText(ticked, { exact: true }),
      });
      await tickedRow.getByRole("checkbox", { name: "Mark complete" }).click();
      await expect(tickedRow).toHaveCount(0);
      const quickAdd = page.getByRole("textbox", { name: "Quick add task" });
      await quickAdd.fill(added);
      await quickAdd.press("Enter");
      await expect(page.getByText(added, { exact: true })).toBeVisible();
      await expect(refresh).toBeDisabled();

      // The edits made the load read again (unfiltered); its answer is held after the server
      // sent it. A third edit lands while that stale answer is on its way.
      await expect.poll(() => rereads, { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
      await expect(refresh).toBeDisabled();
      const otherTitle = `${LIST_A} other`;
      const otherRow = page.locator(".tasks-list-row").filter({
        has: page.locator(".list-item__title").getByText(otherTitle, { exact: true }),
      });
      await otherRow.getByRole("checkbox", { name: "Mark complete" }).click();
      await expect(otherRow).toHaveCount(0);

      await expect(refresh).toBeEnabled({ timeout: 90_000 });
      // The finished load did not put the older copy back.
      await expect(page.getByText(added, { exact: true })).toBeVisible();
      await expect(tickedRow).toHaveCount(0);
      const state = await serverState(RUN);
      const tickedId = state.tasks.find((t) => t.title === ticked)?.id;
      expect(tickedId, "the ticked task exists on the server").toBeTruthy();
      expect((await serverTask(tickedId as string))?.status).toBe("completed");
      expect(state.tasks.some((t) => t.title === added)).toBe(true);
      // The edit made during the re-read is not undone either.
      await expect(otherRow).toHaveCount(0);
      const otherId = state.tasks.find((t) => t.title === otherTitle)?.id;
      expect(otherId, "the second task exists on the server").toBeTruthy();
      expect((await serverTask(otherId as string))?.status).toBe("completed");
    } finally {
      await context.close();
      await deleteList(listA);
      await deleteList(listB);
    }
  });
});
