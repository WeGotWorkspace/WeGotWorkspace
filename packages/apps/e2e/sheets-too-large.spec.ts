// A crafted `.csv` that would pad to millions of cells (review of #2471): Sheets says it is too
// large to open instead of hanging on "Joining…", and the file on the server stays as it was.
import { expect, test } from "./helpers/live-test";
import {
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  sheetsUrlForFile,
  TEAM_ROOT,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

test("a .csv too large to open says so and is left alone", async ({ page }) => {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-too-large-${Date.now()}.csv`;
  // One row 9,000 wide and 1,000 short rows: 11 KB that pads to 9 million cells.
  const text = `${",".repeat(9_000)}\n${"x\n".repeat(1_000)}`;
  await putSheet(OWNER, apiPath, text);
  try {
    await page.goto(sheetsUrlForFile(apiPath));
    await expect(page.getByTestId("sheets-too-large")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(3_000);
    expect(await readSheetFile(OWNER, apiPath)).toBe(text);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
