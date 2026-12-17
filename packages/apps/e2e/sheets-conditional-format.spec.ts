// Conditional formatting (#2656) in the real app: presets from the format bar with the real
// mouse, rules in the file, in the column settings, after a reload and in a second tab, the
// file's own IF(...) styles, and the Excel file it downloads opened in a real reader.
import ExcelJS from "exceljs";
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  TEAM_ROOT,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 15_000 });

const SHOTS = process.env.WGW_SHOTS_DIR ?? "test-results/condfmt";

const FILE = `---
title: Voorraad
defs:
  limit: 4
columns:
  - ref: item
  - ref: stock
    type: number
    style:
      fill: IF(@stock < limit, "#fff3cd", "#ffffff")
  - ref: delta
    type: number
---
item,stock,delta
Peren,3,-2
Appels,12,5
Pruimen,0,-8
Vijgen,6,1
`;

/** The ⋮ button of the rule row with this name. */
const ruleActions = (page: import("@playwright/test").Page, name: string) =>
  page
    .locator(".sheets-rule-line")
    .filter({ hasText: name })
    .getByRole("button", { name: "Rule actions" });

const cssVar = (page: import("@playwright/test").Page, r: number, c: number, name: string) =>
  cellAt(page, r, c).evaluate((el, v) => (el as HTMLElement).style.getPropertyValue(v), name);

/** The column settings pane starts closed: open it from the cell context menu like a person. */
async function openSettings(page: import("@playwright/test").Page, r: number, c: number) {
  const pane = page.locator(".sheets-workspace__settings");
  if ((await pane.getAttribute("data-open")) === "true") return;
  await cellAt(page, r, c).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Column settings…" }).click();
  await expect(pane).toHaveAttribute("data-open", "true");
}

test.describe("Sheets conditional formatting", () => {
  test("presets, settings list, reload, second tab, file formulas, Excel export", async ({
    page,
    context,
  }) => {
    const apiPath = `${TEAM_ROOT}/e2e-condfmt-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, FILE);
    await page.setViewportSize({ width: 1600, height: 1150 });
    try {
      await openSheet(page, apiPath);

      // The file's own IF(...) styles draw: stock < limit is yellow, the rest white.
      await expect.poll(() => cssVar(page, 1, 2, "--sx-cell-fill")).toBe("#fff3cd");
      expect(await cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffffff");
      expect(await cssVar(page, 3, 2, "--sx-cell-fill")).toBe("#fff3cd");

      // Negative numbers on delta: real click on the cell, the format bar menu, the item.
      await cellAt(page, 1, 3).click();
      await page.getByRole("button", { name: "Conditional formatting" }).click();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/1-menu.png` });
      await page.getByRole("menuitem", { name: "Negative numbers" }).click();
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");
      expect(await cssVar(page, 2, 3, "--sx-cell-color")).toBe("");
      await openSettings(page, 1, 3);
      await expect(
        page.getByLabel("Column settings").getByText("Negative numbers", { exact: true }),
      ).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/2-negative.png` });

      // Greater than 4 on stock: the dialog, typed value, then Add rule.
      await cellAt(page, 1, 2).click();
      await page.getByRole("button", { name: "Conditional formatting" }).click();
      await page.getByRole("menuitem", { name: "Greater than…" }).click();
      const dialog = page.getByRole("dialog", { name: "Conditional formatting" });
      await dialog.getByRole("textbox", { name: "Value" }).fill("4");
      // Nothing chosen yet: no colour, no text style, so no rule to add.
      await expect(dialog.getByRole("button", { name: "Add rule" })).toBeDisabled();
      // Fill colour through the suite's colour picker, text style through the multi-select.
      await dialog.getByRole("button", { name: "Fill colour" }).click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/3a-picker.png` });
      await page
        .getByRole("radio", { name: /#ffe599/i })
        .first()
        .click();
      await page.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "Text style" }).click();
      await page.getByRole("menuitem", { name: "Bold" }).click();
      await page.getByRole("menuitem", { name: "Italic" }).click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/3b-textstyle.png` });
      await page.keyboard.press("Escape");
      await expect(dialog.getByRole("button", { name: "Text style" })).toHaveText(/Bold, Italic/);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/3-dialog.png` });
      await dialog.getByRole("button", { name: "Add rule" }).click();
      await expect.poll(() => cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffe599");
      await expect(cellAt(page, 2, 2)).toHaveClass(/is-bold/);
      await expect(cellAt(page, 2, 2)).toHaveClass(/is-italic/);
      // The file's own rule is kept as it was, under the new one.
      expect(await cssVar(page, 1, 2, "--sx-cell-fill")).toBe("#fff3cd");
      expect(await cssVar(page, 4, 2, "--sx-cell-fill")).toBe("#ffe599");
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/4-greater.png` });

      // In the file, portable text; the file's own formula untouched inside.
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .toContain('IF(@stock > 4, "#ffe599", IF(@stock < limit, "#fff3cd", "#ffffff"))');
      const text = (await readSheetFile(OWNER, apiPath)) ?? "";
      expect(text).toContain('color: IF(@delta < 0, "#cc0000")');

      // Reload: the rules are still there and drawn.
      await page.reload();
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffe599");
      expect(await cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");

      // A second tab of the same spreadsheet sees them (collab), and a removal reaches it.
      const second = await context.newPage();
      await openSheet(second, apiPath);
      await expect.poll(() => cssVar(second, 2, 2, "--sx-cell-fill")).toBe("#ffe599");

      // Column settings list the rules; remove "Greater than 4" with a real click.
      await cellAt(page, 1, 2).click();
      await openSettings(page, 1, 2);
      await expect(
        page.getByLabel("Column settings").getByText("Greater than 4", { exact: true }),
      ).toBeVisible();
      // No empty-state text, and "Add rule" is a plain text action.
      await expect(page.getByText(/No rules/)).toHaveCount(0);
      await expect(
        page.getByLabel("Column settings").getByRole("button", { name: "Add rule" }),
      ).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/5-settings.png` });
      // The row: colour chip and text style marks, then the ⋮ menu. No summary text below the name.
      const settings = page.getByLabel("Column settings");
      await expect(settings.getByText("Bold, Italic")).toHaveCount(0);
      await expect(settings.getByRole("img", { name: "Bold" })).toBeVisible();
      await expect(settings.getByRole("img", { name: "Fill colour" }).first()).toBeVisible();
      await settings.getByRole("img", { name: "Italic" }).hover();
      await expect(page.getByRole("tooltip", { name: "Italic" })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/9-chip-tooltip.png` });
      await expect(settings.locator('[data-mark="bold"]')).toBeVisible();
      await expect(settings.locator('[data-mark="italic"]')).toBeVisible();
      await expect(settings.locator('[data-mark="underline"]')).toHaveCount(0);
      const actions = ruleActions(page, "Greater than 4");
      await actions.click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/7-row-menu.png` });
      // Move down: the file's own rule now wins first; move it back up again.
      await page.getByRole("menuitem", { name: "Move down" }).click();
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .toContain('IF(@stock < limit, "#fff3cd", IF(@stock > 4, "#ffe599", "#ffffff"))');
      await expect.poll(() => cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffe599");
      await ruleActions(page, "Greater than 4").click();
      await page.getByRole("menuitem", { name: "Move up" }).click();
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .toContain('IF(@stock > 4, "#ffe599", IF(@stock < limit, "#fff3cd", "#ffffff"))');

      // Delete: toast with Undo; Undo brings the rule back in the same place.
      await ruleActions(page, "Greater than 4").click();
      await page.getByRole("menuitem", { name: "Delete rule" }).click();
      await expect(page.getByText("Rule deleted")).toBeVisible();
      await expect.poll(() => cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffffff");
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/8-toast-undo.png` });
      // The format bar has an Undo of its own: this one is the toast's.
      await page
        .getByRole("region", { name: /App notifications/ })
        .getByRole("button", { name: "Undo" })
        .click();
      await expect.poll(() => cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffe599");
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .toContain('IF(@stock > 4, "#ffe599", IF(@stock < limit, "#fff3cd", "#ffffff"))');
      await expect(page.getByText("Greater than 4", { exact: true })).toBeVisible();
      await ruleActions(page, "Greater than 4").click();
      await page.getByRole("menuitem", { name: "Delete rule" }).click();
      await expect.poll(() => cssVar(page, 2, 2, "--sx-cell-fill")).toBe("#ffffff");
      await expect.poll(() => cssVar(second, 2, 2, "--sx-cell-fill")).toBe("#ffffff");
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .toContain('fill: IF(@stock < limit, "#fff3cd", "#ffffff")');
      await second.close();

      // Excel: download through the real menu and open the file in a real reader.
      await page.getByRole("button", { name: "More actions" }).click();
      const menuItem = page.getByRole("menuitem", { name: "Download as Excel (.xlsx)" });
      const downloading = page.waitForEvent("download");
      await menuItem.click();
      const file = await (await downloading).path();
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(file);
      const ws = wb.worksheets[0] as ExcelJS.Worksheet;
      const formats = (
        ws as unknown as {
          conditionalFormattings: { ref: string; rules: { formulae: string[] }[] }[];
        }
      ).conditionalFormattings;
      expect(formats.map((f) => f.ref)).toEqual(["C2:C5"]);
      expect(formats[0]?.rules[0]?.formulae[0]).toBe("C2<0");
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("strikethrough from the format bar, and ⌘Z / ⌘⇧Z for rule add, edit and delete", async ({
    page,
  }) => {
    const apiPath = `${TEAM_ROOT}/e2e-condfmt-undo-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, FILE);
    await page.setViewportSize({ width: 1600, height: 1150 });
    try {
      await openSheet(page, apiPath);
      const settings = page.getByLabel("Column settings");

      // Strikethrough toggle next to B / I / U: one cell, then the whole column.
      await cellAt(page, 1, 3).click();
      const strike = page.getByRole("button", { name: "Strikethrough" });
      await strike.hover();
      await expect(page.getByRole("tooltip", { name: "Strikethrough" })).toBeVisible();
      await strike.click();
      await expect(strike).toHaveAttribute("aria-pressed", "true");
      await expect(cellAt(page, 1, 3)).toHaveClass(/is-strike/);
      await expect(cellAt(page, 2, 3)).not.toHaveClass(/is-strike/);
      await page.screenshot({ path: `${SHOTS}/10-strikethrough-cell.png` });
      await strike.click();
      await expect(cellAt(page, 1, 3)).not.toHaveClass(/is-strike/);
      await page.getByRole("columnheader", { name: /delta/ }).click();
      await page.getByRole("button", { name: "Strikethrough" }).click();
      await expect(cellAt(page, 3, 3)).toHaveClass(/is-strike/);
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .toContain("strikethrough: true");
      await page.keyboard.press("ControlOrMeta+Shift+X");
      await expect(cellAt(page, 3, 3)).not.toHaveClass(/is-strike/);
      await expect
        .poll(async () => (await readSheetFile(OWNER, apiPath)) ?? "")
        .not.toContain("strikethrough");

      // Add a rule, then ⌘Z takes it back and ⌘⇧Z puts it back (focus in the grid).
      await cellAt(page, 1, 3).click();
      await page.getByRole("button", { name: "Conditional formatting" }).click();
      await page.getByRole("menuitem", { name: "Negative numbers" }).click();
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");
      await cellAt(page, 1, 3).click();
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("");
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");

      // Delete from the rule panel; focus stays there; ⌘Z brings it back, ⌘⇧Z deletes again.
      await openSettings(page, 1, 3);
      await ruleActions(page, "Negative numbers").click();
      await page.getByRole("menuitem", { name: "Delete rule" }).click();
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("");
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");
      await expect(settings.getByText("Negative numbers", { exact: true })).toBeVisible();
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("");
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");

      // Edit: a click on the row opens the editor; change the text colour; ⌘Z restores it.
      await settings.getByText("Negative numbers", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Conditional formatting" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Text colour" }).click();
      await page
        .getByRole("radio", { name: /#1155cc/i })
        .first()
        .click();
      await dialog.getByRole("button", { name: "Text style" }).click();
      await page.getByRole("menuitem", { name: "Bold" }).click();
      await page.keyboard.press("Escape");
      await page.screenshot({ path: `${SHOTS}/11-edit-rule.png` });
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#1155cc");
      await expect(cellAt(page, 1, 3)).toHaveClass(/is-bold/);
      await expect(dialog).toBeHidden();
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => cssVar(page, 1, 3, "--sx-cell-color")).toBe("#cc0000");
      await expect(cellAt(page, 1, 3)).not.toHaveClass(/is-bold/);
      // The ⋮ menu has Edit rule too.
      await ruleActions(page, "Negative numbers").click();
      await expect(page.getByRole("menuitem", { name: "Edit rule" })).toBeVisible();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/12-row-menu-edit.png` });
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });
});
