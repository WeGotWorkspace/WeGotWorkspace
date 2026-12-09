// Data validation for a range of cells (#2664), driven like a person: select cells, open
// "Data validation…" from the cell menu, set allowed values, see the marker, move a row, and
// remove the rule from the sheet settings. The file keeps a sheet-level `validate` rule with
// an address (ycsv-spec §3.3.2, §3.6).
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  goTo,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  TEAM_ROOT,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const FILE = ycsv(
  "Sheet1",
  [{ ref: "taak" }, { ref: "aantal", type: "number" }],
  [
    ["Huur", "1"],
    ["Boter", "2"],
    ["Kaas", "3"],
    ["Melk", "4"],
  ],
);

async function fileText(apiPath: string): Promise<string> {
  return (await readSheetFile(OWNER, apiPath)) ?? "";
}

test("a rule on two cells is stored with an address, flags a wrong value and follows a move", async ({
  page,
}) => {
  const apiPath = `${TEAM_ROOT}/e2e-range-validation-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE);
  try {
    await openSheet(page, apiPath);
    // taak1:taak2 (Huur, Boter).
    await goTo(page, "taak1");
    await page.keyboard.press("Shift+ArrowDown");
    await cellAt(page, 2, 1).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Data validation…" }).click();
    const dialog = page.getByTestId("range-validation-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("taak1:taak2");
    await dialog.getByRole("combobox", { name: "Allowed values" }).click();
    await page.getByRole("option", { name: "Custom…" }).click();
    await page.getByPlaceholder("a, b, c").fill("Huur, Kaas");
    await page.getByRole("button", { name: "Apply" }).click();
    await dialog.getByRole("button", { name: "Done" }).click();

    // Boter is not allowed; Huur is. Cells outside the range are untouched.
    await expect(cellAt(page, 2, 1)).toHaveAttribute("title", /Choose one of: Huur, Kaas/);
    await expect(cellAt(page, 1, 1)).not.toHaveClass(/is-invalid/);
    await expect(cellAt(page, 4, 1)).not.toHaveClass(/is-invalid/);
    await expect.poll(() => fileText(apiPath)).toContain("at: taak1:taak2");

    // Move the first row down: the rule stays with its rows (Boter, Huur).
    await page.screenshot({ path: "test-results/range-validation-rule.png" });
    await goTo(page, "taak1");
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await expect.poll(() => fileText(apiPath)).toContain("at: taak1:taak2");
    await expect(cellAt(page, 1, 1)).toContainText("Boter");
    await expect(cellAt(page, 1, 1)).toHaveAttribute("title", /Choose one of: Huur, Kaas/);

    // The sheet settings list the rule and can remove it.
    await page.reload();
    await expect(page.getByTestId("namebox")).toBeVisible();
    await page
      .getByRole("button", { name: /^Actions for/ })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Edit…" }).click();
    const rules = page.getByTestId("validation-rules");
    await expect(rules).toContainText("taak1:taak2");
    await rules.getByRole("button", { name: /Remove rule/ }).click();
    await expect(rules).toHaveCount(0);
    await expect.poll(() => fileText(apiPath)).not.toContain("validate:");
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
