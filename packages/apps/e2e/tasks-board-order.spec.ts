// Tasks board (live app): a drop writes the card's status and its place in the
// column (sortOrder, X-APPLE-SORT-ORDER) through the save chain. Both survive a
// reload and reach a second tab by inbound sync.
import { expect, test, type Page } from "./helpers/live-test";
import { api, createList, deleteList, OWNER } from "./helpers/tasks-matrix";

const SYNC_TIMEOUT_MS = 25_000;

async function createTask(listId: string, title: string): Promise<string> {
  const res = await api(OWNER, "POST", "/tasks/items", { taskListIds: { [listId]: true }, title });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`Create task failed: ${res.status} ${JSON.stringify(res.json)}`);
  }
  return (res.json as { id: string }).id;
}

async function openBoard(page: Page, listId: string): Promise<void> {
  await page.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });
  const board = page.getByRole("button", { name: "Board", exact: true });
  if ((await board.getAttribute("aria-pressed")) !== "true") await board.click();
  await expect(page.locator(".tasks-board-column").first()).toBeVisible({ timeout: 30_000 });
}

/** The card titles of one column, top to bottom. */
function columnTitles(page: Page, status: string) {
  return page.locator(`.tasks-board-column[data-status="${status}"] .tasks-board-card__title`);
}

test.describe("Tasks board order (live app)", () => {
  let listId: string | null = null;

  test.afterEach(async () => {
    if (listId) await deleteList(listId).catch(() => undefined);
    listId = null;
  });

  test("order and status survive a reload and reach a second tab", async ({ page }) => {
    const stamp = Date.now();
    const [a, b, c] = ["A", "B", "C"].map((name) => `e2e-board-${name}-${stamp}`);
    listId = await createList(`e2e-board-${stamp}`);
    for (const title of [a, b, c]) await createTask(listId, title);

    await openBoard(page, listId);
    const todo = columnTitles(page, "needs-action");
    await expect(todo).toHaveText([a!, b!, c!]);

    const card = (title: string) => page.locator(".tasks-board-card", { hasText: title });
    // C above A: the top half of A. The stored order differs from creation order.
    await card(c!).dragTo(card(a!), { targetPosition: { x: 20, y: 4 } });
    await expect(todo).toHaveText([c!, a!, b!]);

    // B into In progress.
    await card(b!).dragTo(page.locator('.tasks-board-column[data-status="in-process"]'));
    await expect(columnTitles(page, "in-process")).toHaveText([b!]);
    await expect(todo).toHaveText([c!, a!]);

    // Wait for the saves to land, then reload.
    await expect
      .poll(
        async () => {
          type Item = { title: string; workflowStatus?: string; sortOrder?: number };
          const res = await api(
            OWNER,
            "GET",
            `/tasks/items?taskListId=${encodeURIComponent(listId!)}`,
          );
          const items = ((res.json as { list?: Item[] })?.list ?? []) as Item[];
          const find = (title: string) => items.find((item) => item.title === title);
          const cOrder = find(c!)?.sortOrder ?? 0;
          const aOrder = find(a!)?.sortOrder;
          const cFirst = cOrder > 0 && (aOrder === undefined || aOrder === null || cOrder < aOrder);
          return cFirst && find(b!)?.workflowStatus === "in-process";
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    await page.reload();
    await openBoard(page, listId);
    await expect(columnTitles(page, "needs-action")).toHaveText([c!, a!]);
    await expect(columnTitles(page, "in-process")).toHaveText([b!]);

    const second = await page.context().newPage();
    try {
      await openBoard(second, listId);
      await expect(columnTitles(second, "needs-action")).toHaveText([c!, a!], {
        timeout: SYNC_TIMEOUT_MS,
      });
      await expect(columnTitles(second, "in-process")).toHaveText([b!], {
        timeout: SYNC_TIMEOUT_MS,
      });
    } finally {
      await second.close();
    }
  });
});
