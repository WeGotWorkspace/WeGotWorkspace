// A YCSV `notes` entry becomes a comment when the file is opened (ycsv-spec §3.8): the
// text shows on the cell by "Imported note", not by the person who opened the file, and
// opening the file again, in another tab or at the same moment, never adds a second comment.
import { expect, test, type Page } from "./helpers/live-test";
import {
  openSheet,
  openUser,
  OWNER,
  putSheet,
  removeSheet,
  sheetsUrlForFile,
  TEAM_ROOT,
} from "./helpers/sheets-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

const FILE = (run: string) =>
  `---\nsheets:\n  - ref: blad\n    header: true\n    columns:\n      - ref: naam\n      - ref: bedrag\n    notes:\n      bedrag2: Check met Ann\n---\nnaam,bedrag\nAnn,5\nBob,7\n`.replace(
    "blad",
    `blad${run}`,
  );

const dots = (page: Page) => page.getByRole("button", { name: "Open comment" });
const popover = (page: Page) => page.getByRole("dialog", { name: "Comments" });

/** After the conversion has run: one comment, and it stays one. */
async function expectOneComment(page: Page): Promise<void> {
  await expect(dots(page)).toHaveCount(1, { timeout: 30_000 });
  // A duplicate would show up late (the other tab's thread arrives by poll or push).
  await page.waitForTimeout(3_000);
  await expect(dots(page)).toHaveCount(1);
}

test("a note in the file becomes one comment by 'Imported note'", async ({ browser }) => {
  const run = String(Date.now());
  const apiPath = `${TEAM_ROOT}/e2e-sheets-notes-${run}.ycsv`;
  const racePath = `${TEAM_ROOT}/e2e-sheets-notes-race-${run}.ycsv`;
  await putSheet(OWNER, apiPath, FILE(run));
  const context = await openUser(browser, OWNER);
  try {
    const page = await context.newPage();
    await openSheet(page, apiPath);

    // The comment flag on the cell, and its text by the imported author.
    await expect(dots(page)).toHaveCount(1, { timeout: 30_000 });
    await dots(page).click();
    await expect(popover(page)).toContainText("Check met Ann");
    await expect(popover(page)).toContainText("Imported note");
    await expect(popover(page)).not.toContainText(`Imported note:`);
    await expect(popover(page)).not.toContainText(OWNER);
    await expectOneComment(page);

    // A reload: still one.
    await page.reload();
    await expect(page.getByTestId("sheets-loading")).toHaveCount(0, { timeout: 30_000 });
    await expectOneComment(page);

    // A second tab on the same account: still one, in both.
    const second = await context.newPage();
    await openSheet(second, apiPath);
    await expectOneComment(second);
    await expectOneComment(page);

    // A fresh file opened in two tabs at the same moment, before either has converted.
    await putSheet(OWNER, racePath, FILE(`${run}r`));
    const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([a.goto(sheetsUrlForFile(racePath)), b.goto(sheetsUrlForFile(racePath))]);
    await Promise.all([
      expect(a.getByTestId("namebox")).toBeVisible({ timeout: 30_000 }),
      expect(b.getByTestId("namebox")).toBeVisible({ timeout: 30_000 }),
    ]);
    await expectOneComment(a);
    await expectOneComment(b);
  } finally {
    await context.close();
    await removeSheet(OWNER, apiPath);
    await removeSheet(OWNER, racePath);
  }
});
