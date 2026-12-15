// Wrap text and row heights (#2660) in the real app: a wrapped column grows its rows, the
// format bar toggles wrap, a dragged row edge sets a height, it all survives a reload, the
// file on the server keeps it (spec §3.3.1, §3.8) and the Excel export holds it.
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
        style:
          wrap: true
      - ref: los
        width: 220
---
naam,notitie,los
${Array.from({ length: 120 }, (_, i) => `Item ${i + 1},"${i % 3 === 0 ? LONG : "short"}",${LONG}`).join("\n")}
`;

const rowOf = (page: Page, row: number) => page.locator(`[role="row"][aria-rowindex="${row + 1}"]`);
const heightOf = async (page: Page, row: number) => (await rowOf(page, row).boundingBox())!.height;

test("wrap text grows rows, drags set heights, and it all survives a reload and an export", async ({
  page,
}, testInfo) => {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-wrap-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, TEXT);
  try {
    await openSheet(page, apiPath);
    // 1. The wrapped column's long rows are tall, short rows keep the default height.
    await expect.poll(() => heightOf(page, 1)).toBeGreaterThan(70);
    expect(await heightOf(page, 2)).toBeLessThan(45);
    // The row is tall enough for its text: the cell clips nothing.
    const clipped = await cellAt(page, 1, 2).evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(clipped).toBeLessThanOrEqual(1);
    // The unwrapped column stays on one line.
    expect(await cellAt(page, 1, 3).evaluate((el) => el.classList.contains("is-wrap"))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath("1-wrapped-column.png") });

    // 2. Wrap on for the third column from the format bar (whole column: click header, then the toggle).
    await page.getByRole("columnheader", { name: /los/ }).first().click();
    await page.getByRole("button", { name: "Wrap text" }).click();
    await expect(cellAt(page, 1, 3)).toHaveClass(/is-wrap/);
    await expect.poll(() => heightOf(page, 2)).toBeGreaterThan(70);
    await page.screenshot({ path: testInfo.outputPath("2-wrap-from-format-bar.png") });
    // Off again, back to one line.
    await page.getByRole("button", { name: "Wrap text" }).click();
    await expect(cellAt(page, 1, 3)).not.toHaveClass(/is-wrap/);
    await expect.poll(() => heightOf(page, 2)).toBeLessThan(45);
    await page.getByRole("button", { name: "Wrap text" }).click();
    await expect(cellAt(page, 1, 3)).toHaveClass(/is-wrap/);

    // 3. Drag the bottom edge of row 3 down with the mouse.
    const auto = Math.round(await heightOf(page, 3));
    const edge = page.getByTestId("rowresize-2");
    await goTo(page, "naam3");
    const b = (await edge.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 60, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => heightOf(page, 3)).toBeGreaterThan(auto + 40);
    const dragged = Math.round(await heightOf(page, 3));
    await page.screenshot({ path: testInfo.outputPath("3-dragged-row.png") });

    // 4. Scroll far down and click a cell: the right row is selected (windowing, variable heights).
    const grid = page.getByTestId("grid");
    await grid.evaluate((el) => (el.scrollTop = 4000));
    await expect(page.locator('[role="row"][aria-rowindex="12"]')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("4-scrolled.png") });
    // Click a cell in the middle of what is on screen: the name box names exactly that row.
    const rows = await page
      .locator('[role="row"][aria-rowindex]')
      .evaluateAll((els) =>
        els.map((el) => Number(el.getAttribute("aria-rowindex"))).filter((n) => n > 1),
      );
    const mid = rows[Math.floor(rows.length / 2)]!;
    const target = page.locator(`[role="row"][aria-rowindex="${mid}"] [role="gridcell"]`).first();
    await target.scrollIntoViewIfNeeded();
    await target.click();
    await expect(page.getByTestId("namebox")).toHaveValue(`naam${mid - 1}`);

    // 5. The server's file holds the style and the height (data row 3 → row_heights).
    await expect
      .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "", { timeout: 30_000 })
      .toMatch(/row_heights:\s*\n\s+"?3"?: \d+/);
    const saved = (await readSheetFile(OWNER, apiPath)) ?? "";
    expect(saved).toMatch(/wrap: true/);

    // 6. Reload: the same heights come back from the file.
    await page.reload();
    await expect(page.locator('[role="gridcell"]').first()).toBeVisible();
    await expect.poll(() => heightOf(page, 3)).toBeGreaterThan(auto + 40);
    expect(Math.abs((await heightOf(page, 3)) - dragged)).toBeLessThan(3);
    await expect.poll(() => heightOf(page, 1)).toBeGreaterThan(70);

    // 7. Double-click the edge: back to automatic (fits the text, shorter than the dragged one).
    const edge2 = page.getByTestId("rowresize-2");
    // Edits are held back until the file is connected after a reload; retry until it takes.
    await expect
      .poll(
        async () => {
          await edge2.dblclick();
          return Math.round(await heightOf(page, 3));
        },
        { intervals: [1500] },
      )
      .toBe(auto);
    await expect
      .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "", { timeout: 30_000 })
      .not.toMatch(/row_heights/);

    // 8. Drag again, then download as Excel and read it with a real reader.
    const b2 = (await page.getByTestId("rowresize-2").boundingBox())!;
    await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
    await page.mouse.down();
    await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2 + 50, { steps: 6 });
    await page.mouse.up();
    await expect
      .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "", { timeout: 30_000 })
      .toMatch(/row_heights/);
    await page
      .getByRole("button", { name: /more|options/i })
      .first()
      .click()
      .catch(() => undefined);
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: /Download as Excel/ }).click();
    const file = testInfo.outputPath("export.xlsx");
    await (await download).saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0]!;
    expect(ws.getCell("B2").alignment?.wrapText).toBe(true);
    expect(ws.getCell("C2").alignment?.wrapText).toBe(true);
    expect(ws.getCell("A2").alignment?.wrapText).toBeUndefined();
    expect(ws.getRow(4).height ?? 0).toBeGreaterThan(80); // row 3 + header, points
    await page.screenshot({ path: testInfo.outputPath("8-after-export.png") });
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
