// #2654: the person's own filter in the real app: funnels, value list, search, reload, another
// browser, clear and fill over a filtered range, manual hide next to a filter.
import { expect, test } from "./helpers/live-test";
import type { Page } from "@playwright/test";
import {
  cellAt,
  openSheet,
  OWNER,
  putSheet,
  readSheetFile,
  removeSheet,
  shown,
  TEAM_ROOT,
  ycsv,
} from "./helpers/sheets-live";

const SHOTS = process.env.SHEETS_FILTER_SHOTS ?? "";
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
test.describe.configure({ timeout: 180_000 });

/** Row numbers (1-based) whose row has height. */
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

test("filter in the real app", async ({ page, browser }) => {
  const name = `e2e-filter-${Date.now()}`;
  const apiPath = `${TEAM_ROOT}/${name}.ycsv`;
  const rows = [
    ["appel", "rood"],
    ["peer", "groen"],
    ["kers", "rood"],
    ["pruim", "paars"],
    ["banaan", "geel"],
    ["bes", "rood"],
  ];
  const text = ycsv("blad", [{ ref: "naam" }, { ref: "kleur" }], rows);
  await putSheet(OWNER, apiPath, text);
  try {
    await openSheet(page, apiPath);
    expect(await visibleRows(page)).toEqual([1, 2, 3, 4, 5, 6]);
    await page.getByRole("button", { name: "Filter rows" }).click();
    await expect(page.getByTestId("filter-1")).toBeVisible();
    await shot(page, "1-filter-on");

    await page.getByTestId("filter-1").click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    // Search has the focus when the menu opens
    await expect(page.getByRole("searchbox", { name: "Search values" })).toBeFocused();
    await shot(page, "2-popover");
    // uncheck "rood"
    await menu.getByRole("menuitem", { name: /^rood/ }).click();
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);
    await shot(page, "3-filtered");

    // Search narrows the list; Select none then Select all act on matches
    const search = page.getByRole("searchbox", { name: "Search values" });
    await search.fill("g");
    // One toggle row: "Select none" while all matches are on
    await menu.getByRole("menuitem", { name: "Select none" }).click();
    await expect.poll(() => visibleRows(page)).toEqual([4]);
    await menu.getByRole("menuitem", { name: "Select all" }).click();
    await expect(menu.getByRole("menuitem", { name: "Select none" })).toBeVisible();
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);
    await shot(page, "3b-search");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Keyboard only: open the funnel, type to search, arrow to a row, Space toggles, Escape closes
    await page.getByTestId("filter-1").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("searchbox", { name: "Search values" })).toBeFocused();
    await page.keyboard.type("pa");
    // Down from the field: the Select all row, then the matching value
    for (const row of ["Select none", "paars"]) {
      await page.keyboard.press("ArrowDown");
      await expect(page.locator(":focus")).toContainText(row);
    }
    await page.keyboard.press("Space");
    await expect.poll(() => visibleRows(page)).toEqual([2, 5]);
    await page.keyboard.press("Space");
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    // Reload: still filtered, and the file did not change
    await page.reload();
    await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);
    await shot(page, "4-after-reload");
    expect(await readSheetFile(OWNER, apiPath)).toBe(text);

    // Another person (fresh browser context) sees every row
    const other = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    const p2 = await other.newPage();
    await openSheet(p2, apiPath);
    expect(await visibleRows(p2)).toEqual([1, 2, 3, 4, 5, 6]);
    await shot(p2, "4d-other-browser");
    await other.close();

    // Select over the filtered range and clear: only visible rows change
    await cellAt(page, 2, 1).click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await shot(page, "4b-selected");
    await page.keyboard.press("Delete");
    await page.waitForTimeout(1500);
    await shot(page, "4c-after-delete");
    await expect.poll(async () => shown(cellAt(page, 2, 1))).toBe("");
    // row 3 (kers, hidden by the filter) keeps its value

    // Column filter indicator + clear all
    await expect(page.getByTestId("filter-1")).toHaveClass(/is-active/);
    await page.getByRole("button", { name: "Clear all filters" }).click();
    await expect.poll(() => visibleRows(page)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await shown(cellAt(page, 3, 1))).toBe("kers");
    expect(await shown(cellAt(page, 1, 1))).toBe("appel");
    await shot(page, "5-cleared-all");
    void p2;

    // Manual hide and filter side by side: the chip shows only what was hidden by hand
    await page.getByTestId("filter-1").click();
    await menu.getByRole("menuitem", { name: /^rood/ }).click();
    await page.keyboard.press("Escape");
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);
    await page
      .getByRole("rowheader", { name: /^(Row )?4$/ })
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide row" }).click();
    await expect.poll(() => visibleRows(page)).toEqual([2, 5]);
    await shot(page, "6-manual-plus-filter");
    expect(await page.locator(".sx-showchip.is-row").count()).toBe(1);
    await page.locator(".sx-showchip.is-row").first().click();
    await expect.poll(() => visibleRows(page)).toEqual([2, 4, 5]);
    await page.getByRole("button", { name: "Clear all filters" }).click();

    // Toggle off removes the funnels
    await page.getByRole("button", { name: "Filter rows" }).click();
    await expect(page.getByTestId("filter-1")).toHaveCount(0);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
