// The Sheets app around the grid (#2442): Sheets home lists spreadsheets and makes a new
// one, an edit survives a reload and reaches the file, and a plain `.csv` stays CSV until a
// spreadsheet-only change asks "keep CSV or save as a spreadsheet" (ycsv-spec §2.4).
import { expect, test } from "./helpers/live-test";
import {
  expectFileHas,
  expectShown,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  TEAM_ROOT,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

test.describe("Sheets app", () => {
  test("home lists a spreadsheet and opens it; a new one keeps its edits", async ({ page }) => {
    const name = `e2e-sheets-home-${Date.now()}`;
    const apiPath = `${TEAM_ROOT}/${name}.ycsv`;
    await putSheet(OWNER, apiPath, ycsv("blad", [{ ref: "naam" }], [["appel"]]));
    let created: string | null = null;
    try {
      await page.goto("/sheets");
      await page.locator(".app-sidebar").getByText("Team", { exact: true }).click();
      const row = page.getByText(`${name}.ycsv`).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      await row.dblclick();
      await expect(page).toHaveURL(/\/sheets\?/);
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(page, 1, 1, "appel");

      // New spreadsheet from home: name it, it opens in Personal, and keeps what is typed.
      await page.goto("/sheets");
      await page.getByRole("button", { name: "New spreadsheet" }).first().click();
      const create = page.getByRole("dialog", { name: "New spreadsheet" });
      await create.getByRole("textbox", { name: "Name" }).fill(`${name}-new`);
      await create.getByRole("button", { name: "Create" }).click();
      created = `/users/${OWNER}/${name}-new.ycsv`;
      await expect(page).toHaveURL(/\/sheets\?(id|file)=/, { timeout: 30_000 });
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      // A new spreadsheet opens with one empty row, its first cell ready for typing.
      await expect(page.locator('[role="row"][aria-rowindex="3"]')).toHaveCount(0);
      await expect(page.getByRole("gridcell").first()).toBeFocused();
      await page.keyboard.type("hallo", { delay: 10 });
      await page.keyboard.press("Enter");
      await expectFileHas(OWNER, created, ["hallo"]);
      await page.reload();
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(page, 1, 1, "hallo");
    } finally {
      await removeSheet(OWNER, apiPath);
      if (created) await removeSheet(OWNER, created);
    }
  });

  test("a CSV stays CSV until a formula asks to save it as a spreadsheet", async ({ page }) => {
    const base = `${TEAM_ROOT}/e2e-sheets-csv-${Date.now()}`;
    const csvPath = `${base}.csv`;
    await putSheet(OWNER, csvPath, "naam,aantal\nappel,3\npeer,4\n");
    try {
      await openSheet(page, csvPath);

      // A plain value is CSV: no question, and the file stays plain CSV.
      await typeInto(page, "aantal2", "5");
      await expectFileHas(OWNER, csvPath, ["peer,5"]);
      expect((await readSheetFile(OWNER, csvPath)) ?? "").not.toContain("---");

      // A formula is not: Keep CSV takes it back.
      await typeInto(page, "aantal1", "=aantal2*2");
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("Save as a spreadsheet?")).toBeVisible();
      await dialog.getByRole("button", { name: "Keep CSV" }).click();
      await expectShown(page, 1, 2, "3");
      await expectFileHas(OWNER, csvPath, ["appel,3"]);

      // Save as spreadsheet writes a .ycsv next to it with the formula, and opens it.
      await typeInto(page, "aantal1", "=aantal2*2");
      const csvUrl = page.url();
      await dialog.getByRole("button", { name: "Save as spreadsheet" }).click();
      await expect(page).not.toHaveURL(csvUrl, { timeout: 30_000 });
      await expectShown(page, 1, 2, "10");
      await expectFileHas(OWNER, `${base}.ycsv`, ["appel,=aantal2*2"]);
      expect((await readSheetFile(OWNER, csvPath)) ?? "").not.toContain("=aantal2");
    } finally {
      await removeSheet(OWNER, csvPath);
      await removeSheet(OWNER, `${base}.ycsv`);
    }
  });
});
