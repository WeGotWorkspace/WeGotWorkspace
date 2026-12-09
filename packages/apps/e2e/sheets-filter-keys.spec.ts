// Keys and edits around rows the personal filter hides: Enter, Tab, Ctrl+arrow, Ctrl+Home/End and
// PageDown skip them like the plain arrows do, and a merge whose top row is filtered away still
// takes Delete, Space and the arrows (it is drawn from its first shown row).
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  goTo,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  TEAM_ROOT,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 150_000 });

const namebox = (page: Page) => page.getByTestId("namebox");

/** Funnel on column `col`, then switch the value `value` off. */
async function hideValue(page: Page, col: number, value: RegExp) {
  await page.getByRole("button", { name: "Filter rows" }).click();
  await page.getByTestId(`filter-${col - 1}`).click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: value }).click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
}

async function visibleRows(page: Page): Promise<number[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('[role="row"][aria-rowindex]')]
      .map((el) => ({
        i: Number(el.getAttribute("aria-rowindex")) - 1,
        h: el.getBoundingClientRect().height,
      }))
      .filter((r) => r.i >= 1 && r.h > 0)
      .map((r) => r.i)
      .sort((a, b) => a - b),
  );
}

test("Enter, Tab, Ctrl+arrow, Ctrl+Home/End and PageDown skip filtered rows", async ({ page }) => {
  const apiPath = `${TEAM_ROOT}/e2e-filter-keys-${Date.now()}.ycsv`;
  const rows = [
    ["appel", "rood"],
    ["peer", "groen"],
    ["kers", "rood"],
    ["pruim", "paars"],
    ["banaan", "geel"],
    ["bes", "rood"],
  ];
  await putSheet(OWNER, apiPath, ycsv("blad", [{ ref: "naam" }, { ref: "kleur" }], rows));
  try {
    await openSheet(page, apiPath);
    await hideValue(page, 2, /^rood/);
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);

    // Tab and Shift+Tab inside a one-column range walk the shown rows only (and wrap).
    await cellAt(page, 2, 1).click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect(namebox(page)).toHaveValue("naam2:naam5");
    await page.keyboard.press("Tab");
    await expect(page.locator(".sx-cell.is-active")).toHaveAttribute("data-text", "pruim");
    await page.keyboard.press("Tab");
    await expect(page.locator(".sx-cell.is-active")).toHaveAttribute("data-text", "banaan");
    await page.keyboard.press("Tab");
    await expect(page.locator(".sx-cell.is-active")).toHaveAttribute("data-text", "peer");
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator(".sx-cell.is-active")).toHaveAttribute("data-text", "banaan");

    // Enter commits and moves down inside the range, over the hidden row.
    await page.keyboard.press("Enter");
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    await expect(page.locator(".sx-cell.is-active")).toHaveAttribute("data-text", "peer");
    await expectFileHas(OWNER, apiPath, ["banaanx,geel"]);

    // Ctrl+arrow stops on the last shown row, not on the hidden "bes" below it.
    await cellAt(page, 2, 1).click();
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    await expect(namebox(page)).toHaveValue("naam5");
    await page.keyboard.press("ControlOrMeta+ArrowUp");
    await expect(namebox(page)).toHaveValue("naam2");

    // Ctrl+End / Ctrl+Home and PageDown land on shown rows.
    await page.keyboard.press("ControlOrMeta+End");
    await expect(namebox(page)).toHaveValue("kleur5");
    await page.keyboard.press("ControlOrMeta+Home");
    await expect(namebox(page)).toHaveValue("naam2");
    await page.keyboard.press("PageDown");
    await expect(namebox(page)).toHaveValue("naam5");
    await page.keyboard.press("PageUp");
    await expect(namebox(page)).toHaveValue("naam2");
    await page.screenshot({ path: "test-results/filter-keys-1.png" });
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});

test("a merge whose top row is filtered away takes arrows, Delete and Space", async ({ page }) => {
  const apiPath = `${TEAM_ROOT}/e2e-filter-merge-${Date.now()}.ycsv`;
  const text = ycsv(
    "blad",
    [{ ref: "naam" }, { ref: "klaar", type: "boolean" }, { ref: "kleur" }],
    [
      ["appel", "false", "rood"],
      ["peer", "true", "groen"],
      ["kers", "", "rood"],
      ["pruim", "false", "rood"],
    ],
  ).replace("    header: true", "    header: true\n    merges:\n      - klaar2:klaar3");
  await putSheet(OWNER, apiPath, text);
  try {
    await openSheet(page, apiPath);
    await hideValue(page, 3, /^groen/);
    await expect.poll(() => visibleRows(page)).toEqual([1, 3, 4]);
    // The merge is drawn from its first shown row.
    const merged = cellAt(page, 3, 2);
    await expect(merged).toHaveCount(1);
    // Click in a corner: the middle of the cell is the checkbox, which a click would tick.
    const pick = async () => {
      const box = (await merged.boundingBox())!;
      await page.mouse.click(box.x + box.width - 6, box.y + box.height - 6);
    };
    await pick();
    await expect(namebox(page)).toHaveValue("klaar2:klaar3");

    // Arrows leave it from that row, in every direction.
    await page.keyboard.press("ArrowLeft");
    await expect(namebox(page)).toHaveValue("naam3");
    await pick();
    await page.keyboard.press("ArrowRight");
    await expect(namebox(page)).toHaveValue("kleur3");
    await pick();
    await page.keyboard.press("ArrowDown");
    await expect(namebox(page)).toHaveValue("klaar4");
    await page.keyboard.press("ArrowUp");
    await expect(namebox(page)).toHaveValue("klaar2:klaar3");

    // Space flips the value that lives on the (hidden) top-left cell.
    await page.keyboard.press("Space");
    await expectFileHas(OWNER, apiPath, ["peer,false,groen"]);
    await page.keyboard.press("Space");
    await expectFileHas(OWNER, apiPath, ["peer,true,groen"]);

    // Delete clears it, and nothing else.
    await page.keyboard.press("Delete");
    await expectFileHas(OWNER, apiPath, ["peer,,groen"]);
    const file = await readSheetFile(OWNER, apiPath);
    expect(file).toContain("appel,false,rood");
    expect(file).toContain("pruim,false,rood");
    await page.screenshot({ path: "test-results/filter-keys-2.png" });
    await goTo(page, "naam1");
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
