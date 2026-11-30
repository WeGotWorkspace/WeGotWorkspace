// "First row is column names" (#2491) on two tabs of one account: the switch in Sheet settings
// moves row 1 and the column names around on every peer at once, a formula keeps its result
// (it points at the same cell by row id), undo and redo are one step, and a reload keeps it.
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  expectShown,
  openSheet,
  openUser,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
} from "./helpers/sheets-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

const SEEN_MS = 10_000;

/** A `.ycsv` whose first CSV row is data (`header: false`): the grid shows the letters. */
const FILE = [
  "---",
  "sheets:",
  "  - ref: blad",
  "    header: false",
  "---",
  "product,prijs",
  "thee,2",
  "koffie,=B2*2",
  "",
].join("\n");

/** Opens Sheet settings (F2 on the sheet in the sidebar) and clicks the switch. */
async function flipSwitch(page: Page): Promise<void> {
  await page.locator(".collection-sidebar-row__select").first().focus();
  await page.keyboard.press("F2");
  await page.getByRole("switch", { name: "First row is column names" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

const columnHead = (page: Page, column: number) => page.getByTestId(`colhead-${column}`);

/** The names row reads `product`/`prijs`; row 1 is `thee`; the formula cell is 4. */
async function expectNamesOn(page: Page): Promise<void> {
  await expect(columnHead(page, 0)).toContainText("product", { timeout: SEEN_MS });
  await expect(columnHead(page, 1)).toContainText("prijs");
  await expectShown(page, 1, 1, "thee", SEEN_MS);
  await expectShown(page, 2, 1, "koffie", SEEN_MS);
  await expectShown(page, 2, 2, "4", SEEN_MS);
}

/** The letters are back and row 1 is `product`/`prijs`, with the original three rows. */
async function expectNamesOff(page: Page): Promise<void> {
  await expect(columnHead(page, 0)).toHaveText("A", { timeout: SEEN_MS });
  await expect(columnHead(page, 1)).toHaveText("B");
  await expectShown(page, 1, 1, "product", SEEN_MS);
  await expectShown(page, 1, 2, "prijs", SEEN_MS);
  await expectShown(page, 2, 1, "thee", SEEN_MS);
  await expectShown(page, 3, 1, "koffie", SEEN_MS);
  await expectShown(page, 3, 2, "4", SEEN_MS);
}

test.describe("Sheets: first row is column names", () => {
  test("the switch, undo, redo and a reload on two tabs", async ({ browser }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-header-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, FILE);
    const context = await openUser(browser, OWNER);
    try {
      const a = await context.newPage();
      const b = await context.newPage();
      await openSheet(a, apiPath);
      await openSheet(b, apiPath);
      await expectNamesOff(a);
      await expectNamesOff(b);

      // On in tab A: both tabs show the names, row 1 is `thee`, the formula still shows 4.
      await flipSwitch(a);
      await expectNamesOn(a);
      await expectNamesOn(b);

      // One undo in tab A puts the letters and the three rows back on both tabs.
      await cellAt(a, 1, 1).click();
      await a.keyboard.press("ControlOrMeta+z");
      await expectNamesOff(a);
      await expectNamesOff(b);

      // Redo, then reload tab B: the names and the value survive.
      await cellAt(a, 1, 1).click();
      await a.keyboard.press("ControlOrMeta+Shift+z");
      await expectNamesOn(a);
      await expectNamesOn(b);
      await b.reload();
      await openSheet(b, apiPath);
      await expectNamesOn(b);

      // Off in tab B: tab A shows `product,prijs` as row 1 with the letters back.
      await flipSwitch(b);
      await expectNamesOff(b);
      await expectNamesOff(a);
      await expectFileHas(OWNER, apiPath, ["product,prijs", "thee,2", "koffie,=B2*2"]);
    } finally {
      await removeSheet(OWNER, apiPath);
      await context.close();
    }
  });
});
