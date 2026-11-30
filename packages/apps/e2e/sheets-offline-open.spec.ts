// A pinned `.csv` opened offline with a fresh navigation never gets the new-spreadsheet template
// (review of #2471): the guard in the Sheets workspace keeps an offline open from saving
// `A,B,C,D,E,F` over the file once the network returns.
import { expect, test } from "./helpers/live-test";
import { goOfflineKeepingShell, goOnlineAgain } from "./helpers/drive-upload-live";
import {
  expectShown,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  sheetsUrlForFile,
  TEAM_ROOT,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

test.describe("Sheets offline open", () => {
  test("a pinned .csv opened offline is not saved over with the template", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-offline-open-${Date.now()}.csv`;
    await putSheet(OWNER, apiPath, "naam,aantal\nappel,3\n");
    try {
      // Open online once so the file is pinned for offline.
      await openSheet(page, apiPath);
      await expectShown(page, 1, 1, "appel");

      await goOfflineKeepingShell(page);
      await page.goto(sheetsUrlForFile(apiPath));
      // The pinned copy opens, or the grid keeps loading: never the template.
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(page, 1, 1, "appel");
      await expect(page.locator('[role="gridcell"]', { hasText: "A,B,C,D,E,F" })).toHaveCount(0);

      await goOnlineAgain(page);
      await page.waitForTimeout(5_000);
      const text = (await readSheetFile(OWNER, apiPath)) ?? "";
      expect(text.trim()).toBe("naam,aantal\nappel,3");
      expect(text).not.toContain("A,B,C,D,E,F");
    } finally {
      await page.context().unrouteAll({ behavior: "ignoreErrors" });
      await removeSheet(OWNER, apiPath);
    }
  });
});
