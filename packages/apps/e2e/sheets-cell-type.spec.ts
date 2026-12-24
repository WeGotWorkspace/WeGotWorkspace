// Unsupported formulas visible per cell (#2665), driven like a person: a cell that holds only
// the last value of a formula Sheets cannot run is marked and the footer shows the original;
// a type an import gave one cell (§3.7) stays with it when copied and sorted.
import ExcelJS from "exceljs";
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  goTo,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  shown,
  TEAM_ROOT,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const FILE = `---
ycsv_version: 1
columns:
  - ref: item
  - ref: bedrag
    type: number
cells:
  bedrag1:
    type: percent
  bedrag3:
    source_formula: =GOOGLETRANSLATE(A3)
---
item,bedrag
Huur,5
Boter,3
Kaas,1
`;

async function withFile(run: (apiPath: string) => Promise<void>) {
  const apiPath = `${TEAM_ROOT}/e2e-cell-type-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE);
  try {
    await run(apiPath);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
}

const text = (apiPath: string) => async () => (await readSheetFile(OWNER, apiPath)) ?? "";

test("an unsupported formula stays marked through copy, sort and reload", async ({ page }) => {
  await withFile(async (apiPath) => {
    await openSheet(page, apiPath);
    // No menu sets a cell's type: the footer chip is read-only.
    await cellAt(page, 2, 2).click();
    await expect(page.getByTestId("sheets-cell-type")).toContainText("Number");
    await expect(page.getByTestId("sheets-cell-type").getByRole("button")).toHaveCount(0);

    // The imported cell with its own type shows it; the marked cell says why.
    expect(await shown(cellAt(page, 1, 2))).toBe("500%");
    expect(await shown(cellAt(page, 2, 2))).toBe("3");
    const lost = cellAt(page, 3, 2);
    await expect(lost).toHaveAttribute("data-source-formula", "");
    await expect(lost).toHaveAttribute("title", /GOOGLETRANSLATE/);
    await lost.click();
    await page.getByTestId("sheets-lost-formula").click();
    await expect(page.getByRole("menuitem", { name: "=GOOGLETRANSLATE(A3)" })).toBeVisible();
    await page.screenshot({ path: "test-results/marker-and-original-formula.png" });
    await page.keyboard.press("Escape");

    // Copy and paste carry the import-set type.
    await goTo(page, "bedrag1");
    await page.keyboard.press("ControlOrMeta+c");
    await goTo(page, "bedrag2");
    await page.keyboard.press("ControlOrMeta+v");
    await expect.poll(() => shown(cellAt(page, 2, 2))).toBe("500%");

    // Sorting keeps the type and the marker with their rows: Kaas (1) moves to the top.
    await page.getByRole("columnheader", { name: /bedrag/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Sort sheet A → Z" }).click();
    await expect.poll(() => shown(cellAt(page, 1, 1))).toBe("Kaas");
    await expect(cellAt(page, 1, 2)).toHaveAttribute("data-source-formula", "");
    await expect(cellAt(page, 3, 2)).not.toHaveAttribute("data-source-formula", "");
    expect(await shown(cellAt(page, 2, 2))).toBe("500%");
    expect(await shown(cellAt(page, 3, 2))).toBe("500%");
    await page.screenshot({ path: "test-results/after-copy-and-sort.png" });

    // In the file by address (§3.7), and still there after a reload.
    await expect
      .poll(text(apiPath), { timeout: 30_000 })
      .toMatch(/bedrag1:\s+source_formula: =GOOGLETRANSLATE\(A3\)/);
    expect(await text(apiPath)()).toMatch(/bedrag2:\s+type: percent/);
    expect(await text(apiPath)()).toMatch(/bedrag3:\s+type: percent/);
    await page.reload();
    await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => shown(cellAt(page, 2, 2))).toBe("500%");
    await expect(cellAt(page, 1, 2)).toHaveAttribute("data-source-formula", "");
  });
});

test("a value typed over a marked cell ends the marker", async ({ page }) => {
  await withFile(async (apiPath) => {
    await openSheet(page, apiPath);
    await goTo(page, "bedrag3");
    await page.keyboard.type("9", { delay: 10 });
    await page.keyboard.press("Enter");
    await expect(cellAt(page, 3, 2)).not.toHaveAttribute("data-source-formula", "");
    await expect(page.getByTestId("sheets-lost-formula")).toHaveCount(0);
    await expect.poll(text(apiPath), { timeout: 30_000 }).not.toContain("source_formula");
    // The other cell's type is not touched.
    expect(await text(apiPath)()).toMatch(/bedrag1:\s+type: percent/);
    await page.screenshot({ path: "test-results/marker-gone-after-typing.png" });
  });
});

test("a cell in the import report takes you to it in the grid", async ({ page }) => {
  // B2 is an implicit intersection (`@A2`): import keeps its last value and lists the cell.
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Prices");
  ws.getCell("A1").value = "Item";
  ws.getCell("B1").value = "Amount";
  ws.getCell("A2").value = "Rent";
  ws.getCell("B2").value = { formula: "@A2", result: "Rent" };
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());

  await page.goto("/sheets");
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "More create options" }).click();
  await page.getByRole("menuitem", { name: "Import xlsx, ODS or Numbers file" }).click();
  await page.getByTestId("sheets-import-file-input").setInputFiles({
    name: `e2e-report-link-${Date.now()}.xlsx`,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer,
  });
  await page
    .getByRole("dialog", { name: "Import spreadsheet" })
    .getByRole("button", { name: "Import", exact: true })
    .click();

  const report = page.getByRole("dialog", { name: "Import report" });
  const link = report
    .getByRole("listitem")
    .filter({ hasText: "Formulas kept as their last value" })
    .getByRole("button", { name: "Prices B2" });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const fileQuery = new URL(page.url()).searchParams.get("file") ?? "";
  try {
    await link.click();
    await expect(report).toHaveCount(0);
    await expect(page.getByTestId("namebox")).toHaveValue("Amount1");
    await expect(cellAt(page, 1, 2)).toHaveAttribute("data-source-formula", "");
    await expect(cellAt(page, 1, 2)).toHaveClass(/is-active/);
  } finally {
    if (fileQuery) await removeSheet(OWNER, "/" + decodeURIComponent(fileQuery));
  }
});
