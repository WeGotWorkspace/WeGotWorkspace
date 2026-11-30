// Sheets on a phone (#2441): the spreadsheet opens with the grid in view (the sidebar is a
// closed drawer, as in Docs), a tap selects a cell, a double tap edits it with the dock
// above the keyboard, the dock's ✓ saves and ✕ cancels.
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  expectShown,
  openSheet,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
  ycsv,
} from "./helpers/sheets-live";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test.describe.configure({ timeout: 120_000 });

test.describe("Sheets on a phone", () => {
  test("tap selects, double tap edits, the dock saves and cancels", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-touch-${Date.now()}.ycsv`;
    await putSheet(
      OWNER,
      apiPath,
      ycsv(
        "blad",
        [{ ref: "naam" }, { ref: "nummer" }],
        [
          ["a", "1"],
          ["b", "2"],
          ["c", "3"],
        ],
      ),
    );
    try {
      await openSheet(page, apiPath);
      await expect(page.locator("aside.app-sidebar")).toHaveAttribute("data-open", "false");

      const box = page.getByTestId("namebox");
      await cellAt(page, 2, 2).tap();
      await expect(box).toHaveValue("nummer2");

      const doubleTap = async (row: number, column: number) => {
        const at = (await cellAt(page, row, column).boundingBox())!;
        const x = at.x + at.width / 2;
        const y = at.y + at.height / 2;
        // Two taps on the spot make the browser's double tap (a `dblclick`).
        await expect(async () => {
          await page.touchscreen.tap(x, y);
          await page.waitForTimeout(60);
          await page.touchscreen.tap(x, y);
          await expect(page.getByTestId("dock-commit")).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 10_000 });
      };

      await doubleTap(2, 2);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("42");
      await page.getByTestId("dock-commit").tap();
      await expectShown(page, 2, 2, "42");
      await expectFileHas(OWNER, apiPath, ["b,42"]);

      await doubleTap(3, 2);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("99");
      await page.getByTestId("dock-cancel").tap();
      await expect(page.getByTestId("dock-commit")).toHaveCount(0);
      await expectShown(page, 3, 2, "3");
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });
});
