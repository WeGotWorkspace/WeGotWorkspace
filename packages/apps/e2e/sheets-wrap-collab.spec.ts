// Row heights and wrap text are shared state (#2660): two tabs on one spreadsheet. A drag in
// one tab shows in the other, a drag in the other keeps the first row, a reset syncs, and
// turning wrap on grows the rows in both.
import { expect, test, type Page } from "./helpers/live-test";
import { openSheet, OWNER, putSheet, removeSheet, TEAM_ROOT } from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const LONG =
  "A long note that does not fit on one line: it wraps onto more lines and the row grows to show all of it.";
const TEXT = `---
ycsv_version: 1
sheets:
  - ref: blad
    header: true
    columns:
      - ref: naam
        width: 140
      - ref: notitie
        width: 220
---
naam,notitie
${Array.from({ length: 8 }, (_, i) => `Item ${i + 1},${LONG}`).join("\n")}
`;

const rowOf = (page: Page, row: number) => page.locator(`[role="row"][aria-rowindex="${row + 1}"]`);
const heightOf = async (page: Page, row: number) => (await rowOf(page, row).boundingBox())!.height;

/** Drag the bottom edge of data row `row` (1-based) down by `by` px. */
async function drag(page: Page, row: number, by: number): Promise<void> {
  const edge = page.getByTestId(`rowresize-${row - 1}`);
  await edge.scrollIntoViewIfNeeded();
  const b = (await edge.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + by, { steps: 8 });
  await page.mouse.up();
}

test("row heights and wrap sync between two tabs", async ({ page: a }) => {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-wrap-collab-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, TEXT);
  const b = await a.context().newPage();
  try {
    await openSheet(a, apiPath);
    await openSheet(b, apiPath);
    await expect(rowOf(a, 3)).toBeVisible();
    await expect(rowOf(b, 3)).toBeVisible();
    const base = Math.round(await heightOf(a, 3));

    // 1. A drags row 3 down; B shows the new height.
    await drag(a, 3, 44);
    await expect.poll(() => heightOf(a, 3)).toBeGreaterThan(base + 30);
    const dragged = Math.round(await heightOf(a, 3));
    await expect.poll(() => heightOf(b, 3), { timeout: 10_000 }).toBeGreaterThan(base + 30);
    expect(Math.abs((await heightOf(b, 3)) - dragged)).toBeLessThan(3);

    // 2. B drags row 5; A shows it and keeps row 3.
    await drag(b, 5, 30);
    await expect.poll(() => heightOf(b, 5)).toBeGreaterThan(base + 20);
    await expect.poll(() => heightOf(a, 5), { timeout: 10_000 }).toBeGreaterThan(base + 20);
    expect(Math.abs((await heightOf(a, 3)) - dragged)).toBeLessThan(3);

    // 3. A resets row 3 with a double-click on the edge; B follows.
    await a.getByTestId("rowresize-2").dblclick();
    await expect.poll(async () => Math.round(await heightOf(a, 3))).toBe(base);
    await expect.poll(async () => Math.round(await heightOf(b, 3)), { timeout: 10_000 }).toBe(base);
    expect(await heightOf(b, 5)).toBeGreaterThan(base + 20);

    // 4. A turns wrap on for the long column; the rows grow in B.
    await a
      .getByRole("columnheader", { name: /notitie/ })
      .first()
      .click();
    await a.getByRole("button", { name: "Wrap text" }).click();
    await expect.poll(() => heightOf(a, 2)).toBeGreaterThan(70);
    await expect.poll(() => heightOf(b, 2), { timeout: 10_000 }).toBeGreaterThan(70);
  } finally {
    await b.close();
    await removeSheet(OWNER, apiPath);
  }
});
