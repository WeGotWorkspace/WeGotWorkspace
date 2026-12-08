// Cell type and unsupported formulas per cell (#2665), driven like a person: the footer chip
// names the active cell's type, a menu gives one cell its own type, and a cell that holds
// only the last value of a formula Sheets cannot run is marked and keeps the original.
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

test("own type per cell, copied and sorted with its cell, kept after a reload", async ({
  page,
}) => {
  await withFile(async (apiPath) => {
    await openSheet(page, apiPath);

    // The imported formula cell: marked, says why, shows the original in the footer menu.
    const lost = cellAt(page, 3, 2);
    await expect(lost).toHaveAttribute("data-source-formula", "");
    await expect(lost).toHaveAttribute("title", /GOOGLETRANSLATE/);
    await lost.click();
    await expect(page.getByTestId("sheets-cell-type")).toContainText("Number");
    await page.getByTestId("sheets-lost-formula").click();
    await expect(page.getByRole("menuitem", { name: "=GOOGLETRANSLATE(A3)" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Give one cell its own type from the footer menu; its neighbours keep the column's.
    await cellAt(page, 1, 2).click();
    await page.getByTestId("sheets-cell-type").click();
    await page.getByRole("menuitem", { name: "Percent" }).first().click();
    await expect(page.getByTestId("sheets-cell-type")).toContainText("Percent (this cell)");
    await expect.poll(() => shown(cellAt(page, 1, 2))).toBe("500%");
    expect(await shown(cellAt(page, 2, 2))).toBe("3");
    await page.screenshot({ path: "test-results/own-type-and-marker.png" });

    // Copy and paste carry the type.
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

test("a cell goes back to its column's type, and a value of its own ends the marker", async ({
  page,
}) => {
  await withFile(async (apiPath) => {
    await openSheet(page, apiPath);
    await goTo(page, "bedrag1");
    await page.getByTestId("sheets-cell-type").click();
    await page.getByRole("menuitem", { name: "Percent" }).first().click();
    await expect.poll(() => shown(cellAt(page, 1, 2))).toBe("500%");
    await expect(page.getByTestId("sheets-cell-type")).toContainText("Percent (this cell)");
    await page.waitForTimeout(1000);
    await page.getByTestId("sheets-cell-type").click();
    await page.getByRole("menuitem", { name: "Same as the column" }).click({ timeout: 5_000 });
    await expect(page.getByTestId("sheets-cell-type")).not.toContainText("this cell");
    await expect.poll(() => shown(cellAt(page, 1, 2))).toBe("5");

    await goTo(page, "bedrag3");
    await page.keyboard.type("9", { delay: 10 });
    await page.keyboard.press("Enter");
    await expect(cellAt(page, 3, 2)).not.toHaveAttribute("data-source-formula", "");
    await expect.poll(text(apiPath), { timeout: 30_000 }).not.toContain("source_formula");
    expect(await text(apiPath)()).not.toContain("type: percent");
  });
});
