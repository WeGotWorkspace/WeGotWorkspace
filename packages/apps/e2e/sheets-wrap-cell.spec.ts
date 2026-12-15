// Wrap on a single cell is formatting and lives in the file (#2660, spec §3.7): the format bar
// writes `cells.<address>.style.wrap`, another tab and a reload see it, `wrap: false` turns a
// wrapped column off for one cell, and the Excel export carries it as wrapText.
import ExcelJS from "exceljs";
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  goTo,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  TEAM_ROOT,
} from "./helpers/sheets-live";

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
${Array.from({ length: 6 }, (_, i) => `Item ${i + 1},${LONG}`).join("\n")}
`;

const rowOf = (page: Page, row: number) => page.locator(`[role="row"][aria-rowindex="${row + 1}"]`);
const heightOf = async (page: Page, row: number) => (await rowOf(page, row).boundingBox())!.height;
const fileText = async (path: string) => (await readSheetFile(OWNER, path)) ?? "";

test("wrap on one cell is saved in the file, syncs, reloads and exports", async ({
  page,
}, testInfo) => {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-wrap-cell-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, TEXT);
  const b = await page.context().newPage();
  try {
    await openSheet(page, apiPath);
    await openSheet(b, apiPath);
    const base = Math.round(await heightOf(page, 2));
    expect(base).toBeLessThan(45);

    // 1. Wrap one cell from the format bar: only that row grows.
    await goTo(page, "notitie2");
    await page.getByRole("button", { name: "Wrap text" }).click();
    await expect(cellAt(page, 2, 2)).toHaveClass(/is-wrap/);
    await expect(cellAt(page, 1, 2)).not.toHaveClass(/is-wrap/);
    await expect.poll(() => heightOf(page, 2)).toBeGreaterThan(70);
    expect(Math.round(await heightOf(page, 1))).toBe(base);
    expect(
      await cellAt(page, 2, 2).evaluate((el) => el.scrollHeight - el.clientHeight),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath("1-one-cell-wrapped.png") });

    // 2. The file keeps it as a cell override, not on the column.
    await expect
      .poll(() => fileText(apiPath), { timeout: 30_000 })
      .toMatch(/cells:\s*\n\s+notitie2:\s*\n\s+style:\s*\n\s+wrap: true/);
    expect(await fileText(apiPath)).toMatch(/- ref: notitie\n\s+width: 220\n\s+cells:/);

    // 3. A second tab shows the same wrapped row.
    await expect.poll(() => heightOf(b, 2)).toBeGreaterThan(70);
    await expect(cellAt(b, 2, 2)).toHaveClass(/is-wrap/);
    await page.screenshot({ path: testInfo.outputPath("2-second-tab-checked.png") });
    await b.screenshot({ path: testInfo.outputPath("2b-second-tab.png") });

    // 4. Reload keeps it.
    await page.reload();
    await expect(page.locator('[role="gridcell"]').first()).toBeVisible();
    await expect(cellAt(page, 2, 2)).toHaveClass(/is-wrap/);
    await expect.poll(() => heightOf(page, 2)).toBeGreaterThan(70);
    await page.screenshot({ path: testInfo.outputPath("3-after-reload.png") });

    // 5. The Excel export carries wrapText for that cell only.
    await page
      .getByRole("button", { name: /more|options/i })
      .first()
      .click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: /Download as Excel/ }).click();
    const file = testInfo.outputPath("export.xlsx");
    await (await download).saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0]!;
    expect(ws.getCell("B3").alignment?.wrapText).toBe(true);
    expect(ws.getCell("B2").alignment?.wrapText).toBeUndefined();
    expect(ws.getCell("B4").alignment?.wrapText).toBeUndefined();

    // 6. Wrap the whole column, then turn it off for one cell: `wrap: false` in the file.
    await page
      .getByRole("columnheader", { name: /notitie/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Wrap text" }).click();
    await expect(cellAt(page, 4, 2)).toHaveClass(/is-wrap/);
    await goTo(page, "notitie4");
    await page.getByRole("button", { name: "Wrap text" }).click();
    await expect(cellAt(page, 4, 2)).not.toHaveClass(/is-wrap/);
    await expect(cellAt(page, 5, 2)).toHaveClass(/is-wrap/);
    await expect.poll(() => heightOf(page, 4)).toBeLessThan(45);
    await expect
      .poll(() => fileText(apiPath), { timeout: 30_000 })
      .toMatch(/notitie4:\s*\n\s+style:\s*\n\s+wrap: false/);
    await page.screenshot({ path: testInfo.outputPath("4-column-wrapped-one-off.png") });
    await page.reload();
    await expect(page.locator('[role="gridcell"]').first()).toBeVisible();
    await expect(cellAt(page, 4, 2)).not.toHaveClass(/is-wrap/);
    await expect(cellAt(page, 5, 2)).toHaveClass(/is-wrap/);
  } finally {
    await b.close();
    await removeSheet(OWNER, apiPath);
  }
});
