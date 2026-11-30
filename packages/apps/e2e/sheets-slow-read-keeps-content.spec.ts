// A spreadsheet that has content is never saved over with the new-spreadsheet template (review
// of #2471): when the text read outlasts the content gate (8 s), the grid waits for the real
// text instead of seeding `A,B,C,D,E,F`, and an edit lands on the original rows.
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  expectShown,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  sheetsUrlForFile,
  TEAM_ROOT,
  typeInto,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

test.describe("Sheets slow read", () => {
  test("a .csv whose text arrives after the content gate keeps its rows", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-slow-${Date.now()}.csv`;
    await putSheet(OWNER, apiPath, "naam,aantal\nappel,3\npeer,5\n");
    try {
      await page.route(
        (url) => url.pathname.endsWith("/files/collaboration"),
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          await new Promise((resolve) => setTimeout(resolve, 10_000));
          return route.continue();
        },
      );
      await page.goto(sheetsUrlForFile(apiPath));
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("sheets-loading")).toHaveCount(0, { timeout: 40_000 });
      await expect(cellAt(page, 1, 1).first()).toBeVisible();
      await expectShown(page, 1, 1, "appel");

      await typeInto(page, "aantal1", "8");
      await expectFileHas(OWNER, apiPath, ["appel,8", "peer,5"]);
      const text = (await readSheetFile(OWNER, apiPath)) ?? "";
      expect(text).not.toContain("A,B,C,D,E,F");
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });
});
