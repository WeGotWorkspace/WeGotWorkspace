// Sheets for a screen reader (#2438, #2440): the grid names itself and its size, focus sits
// on a real gridcell whose name is its value (an error says what it means), headers are
// named, and a collaborator changing the cell under my focus is announced in a polite live
// region, not per keystroke.
import { expect, test } from "./helpers/live-test";
import {
  goTo,
  openSheet,
  openUser,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
  TEAMMATE,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 120_000 });

const COLUMNS = [{ ref: "naam" }, { ref: "nummer" }];
const ROWS = [
  ["a", "1"],
  ["b", "=1/0"],
];

test.describe("Sheets for a screen reader", () => {
  test("grid, focused cell, headers and an announced remote change", async ({ browser }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-a11y-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, ycsv("blad", COLUMNS, ROWS));
    const owner = await openUser(browser, OWNER);
    const teammate = await openUser(browser, TEAMMATE);
    try {
      const a = await owner.newPage();
      await openSheet(a, apiPath);

      const grid = a.getByRole("grid", { name: "blad sheet" });
      await expect(grid).toHaveAttribute("aria-rowcount", "3");
      await expect(grid).toHaveAttribute("aria-colcount", "3");
      await expect(a.getByRole("columnheader", { name: "naam" })).toBeVisible();
      await expect(a.getByRole("columnheader", { name: "nummer" })).toBeVisible();

      // Focus is on the cell itself, named by its value; an error explains itself.
      await goTo(a, "naam1");
      await expect(a.getByRole("gridcell", { name: "a" })).toBeFocused();
      await a.keyboard.press("ArrowRight");
      await a.keyboard.press("ArrowDown");
      await expect(a.getByRole("gridcell", { name: /#DIV\/0!, division by zero/ })).toBeFocused();

      // The teammate changes the cell under the owner's focus: the owner hears it.
      await goTo(a, "nummer1");
      const b = await teammate.newPage();
      await openSheet(b, apiPath);
      // A live region is cleared after it spoke, so collect what it said.
      await a.evaluate(() => {
        const said: string[] = [];
        (window as unknown as { __said: string[] }).__said = said;
        new MutationObserver(() => {
          for (const el of document.querySelectorAll('[aria-live="polite"]'))
            if (el.textContent && !said.includes(el.textContent)) said.push(el.textContent);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await typeInto(b, "nummer1", "42");
      await expect
        .poll(() => a.evaluate(() => (window as unknown as { __said: string[] }).__said), {
          timeout: 15_000,
        })
        .toContainEqual(expect.stringMatching(/changed .*42/));
      await expect(a.getByRole("gridcell", { name: "42" })).toBeFocused();
    } finally {
      await removeSheet(OWNER, apiPath);
      await Promise.all([owner.close(), teammate.close()]);
    }
  });
});
