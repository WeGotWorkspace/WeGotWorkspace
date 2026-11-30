// Grid operations a person does with mouse and keyboard (#2439): fill a formula down with
// the fill handle, copy and paste, undo and redo, insert a row from the context menu, and
// move, edit and cancel with the keyboard. Every result is checked on screen and in the
// file on the server.
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  expectShown,
  goTo,
  openSheet,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const COLUMNS = [{ ref: "naam" }, { ref: "nummer" }, { ref: "dubbel" }];
const ROWS = [
  ["a", "1", "=nummer1*2"],
  ["b", "2", ""],
  ["c", "3", ""],
  ["d", "4", ""],
];

async function withSheet(page: Page, run: (apiPath: string) => Promise<void>): Promise<void> {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-ops-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, ycsv("blad", COLUMNS, ROWS));
  try {
    await openSheet(page, apiPath);
    await run(apiPath);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
}

const box = (page: Page) => page.getByTestId("namebox");

test.describe("Sheets grid operations", () => {
  test("the fill handle copies a formula down, shifting its row", async ({ page }) => {
    await withSheet(page, async (apiPath) => {
      await expectShown(page, 1, 3, "2");
      await goTo(page, "dubbel1");
      const handle = page.getByTestId("fill-handle");
      await expect(handle).toBeVisible();
      const from = (await handle.boundingBox())!;
      const to = (await cellAt(page, 4, 3).boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
      await page.mouse.up();
      await expectShown(page, 2, 3, "4");
      await expectShown(page, 4, 3, "8");
      await expectFileHas(OWNER, apiPath, ["b,2,=nummer2*2", "d,4,=nummer4*2"]);
    });
  });

  test("copy and paste a cell, then undo and redo it", async ({ page }) => {
    await withSheet(page, async (apiPath) => {
      await goTo(page, "naam1");
      await page.keyboard.press("ControlOrMeta+c");
      await goTo(page, "naam3");
      await page.keyboard.press("ControlOrMeta+v");
      await expectShown(page, 3, 1, "a");
      await expectFileHas(OWNER, apiPath, ["a,3,"]);

      await page.keyboard.press("ControlOrMeta+z");
      await expectShown(page, 3, 1, "c");
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expectShown(page, 3, 1, "a");
    });
  });

  test("the context menu inserts a row above", async ({ page }) => {
    await withSheet(page, async (apiPath) => {
      await cellAt(page, 2, 1).click({ button: "right" });
      await page.getByRole("menuitem", { name: /Insert 1 row above/ }).click();
      await expectShown(page, 2, 1, "");
      await expectShown(page, 3, 1, "b");
      // The formula of row 1 still reads row 1; the moved rows keep their values.
      await expectShown(page, 1, 3, "2");
      await typeInto(page, "naam2", "nieuw");
      await expectFileHas(OWNER, apiPath, ["a,1,=nummer1*2", "nieuw", "b,2,"]);
    });
  });

  test("the keyboard moves, edits and cancels", async ({ page }) => {
    await withSheet(page, async () => {
      await goTo(page, "naam1");
      await page.keyboard.press("ArrowRight");
      await expect(box(page)).toHaveValue("nummer1");
      await page.keyboard.press("ArrowDown");
      await expect(box(page)).toHaveValue("nummer2");
      await page.keyboard.press("Tab");
      await expect(box(page)).toHaveValue("dubbel2");

      // Typing replaces the value; Escape takes it back.
      await goTo(page, "nummer2");
      await page.keyboard.type("99");
      await page.keyboard.press("Escape");
      await expectShown(page, 2, 2, "2");

      // F2 edits the value in place; Enter commits and moves down.
      await page.keyboard.press("F2");
      await page.keyboard.type("0");
      await page.keyboard.press("Enter");
      await expectShown(page, 2, 2, "20");
      await expect(box(page)).toHaveValue("nummer3");

      // A formula error names itself on screen.
      await typeInto(page, "dubbel3", "=1/0");
      await expectShown(page, 3, 3, "#DIV/0!");
    });
  });
});
