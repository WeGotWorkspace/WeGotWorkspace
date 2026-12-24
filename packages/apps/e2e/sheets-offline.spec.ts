// Sheets offline and back (review of #2471): a cell typed offline stays on screen, waits as
// unsaved, and reaches the file when the network returns, for a spreadsheet and
// for a plain `.csv` (which stays plain CSV).
import { expect, test } from "./helpers/live-test";
import { expectOfflineIndicator } from "./helpers/docs-live";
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

test.describe("Sheets offline", () => {
  test("a cell typed offline is saved when the network returns", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-offline-${Date.now()}.ycsv`;
    const token = `offline${Date.now()}`;
    await putSheet(OWNER, apiPath, ycsv("blad", [{ ref: "naam" }], [["appel"], ["peer"]]));
    try {
      await openSheet(page, apiPath);
      await expectShown(page, 1, 1, "appel");

      await page.context().setOffline(true);
      await expectOfflineIndicator(page);
      await typeInto(page, "naam2", token);
      await expectShown(page, 2, 1, token);
      expect((await readSheetFile(OWNER, apiPath)) ?? "").not.toContain(token);

      await page.context().setOffline(false);
      await expectFileHas(OWNER, apiPath, [token, "appel"]);
      await page.reload();
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(page, 2, 1, token);
    } finally {
      await page.context().setOffline(false);
      await removeSheet(OWNER, apiPath);
    }
  });

  test("a .csv edited offline stays plain CSV when it is saved", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-offline-${Date.now()}.csv`;
    await putSheet(OWNER, apiPath, "naam,aantal\nappel,3\n");
    try {
      await openSheet(page, apiPath);
      await expectShown(page, 1, 2, "3");

      await page.context().setOffline(true);
      await expectOfflineIndicator(page);
      await typeInto(page, "aantal1", "8");
      await expectShown(page, 1, 2, "8");
      expect((await readSheetFile(OWNER, apiPath)) ?? "").toContain("appel,3");

      await page.context().setOffline(false);
      await expectFileHas(OWNER, apiPath, ["appel,8"]);
      expect((await readSheetFile(OWNER, apiPath)) ?? "").not.toContain("---");
    } finally {
      await page.context().setOffline(false);
      await removeSheet(OWNER, apiPath);
    }
  });
});
