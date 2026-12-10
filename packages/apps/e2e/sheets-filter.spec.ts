// #2654: the person's own filter in the real app: funnels, value list, search, reload, another
// browser, clear and fill over a filtered range, manual hide next to a filter.
import { expect, test, type Page } from "./helpers/live-test";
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

/** A file with a hidden row, a wrapped merge across two columns and a merge across two rows. */
const LONG = "Een lange notitie die niet op een regel past en dus over meerdere regels loopt";
const MIXED = [
  "---",
  "sheets:",
  "  - ref: blad",
  "    header: true",
  "    columns:",
  "      - ref: naam",
  "        style:",
  "          wrap: true",
  "      - ref: kleur",
  "    hidden_rows:",
  "      - 4",
  "    merges:",
  "      - naam1:kleur1",
  "      - naam5:naam6",
  "---",
  "naam,kleur",
  `"${LONG}",`,
  "peer,groen",
  "kers,rood",
  "pruim,paars",
  "banaan,geel",
  "bes,rood",
  "",
].join("\n");

test("filter next to hidden rows, merges and wrap", async ({ page }) => {
  const apiPath = `${TEAM_ROOT}/e2e-filter-mixed-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, MIXED);
  try {
    await openSheet(page, apiPath);
    // Row 4 is hidden in the file; the long text wraps over its merge
    await expect.poll(() => visibleRows(page)).toEqual([1, 2, 3, 5, 6]);
    const wide = cellAt(page, 1, 1);
    await expect(wide).toHaveAttribute("aria-colspan", "2");
    await expect(wide).toHaveClass(/is-wrap/);

    // Filter on "kleur": switch rood off. Rows 3 and 6 go (row 1 is blank in kleur, under its
    // merge, so it stays); row 4 stays hidden by hand
    await page.getByRole("button", { name: "Filter rows" }).click();
    await page.getByTestId("filter-1").click();
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitem", { name: /^rood/ }).click();
    await page.keyboard.press("Escape");
    await expect.poll(() => visibleRows(page)).toEqual([1, 2, 5]);
    // The merge over rows 5 and 6 is one row tall while row 6 is filtered away
    const one = (await cellAt(page, 2, 1).boundingBox())!;
    const tall = cellAt(page, 5, 1);
    await expect(tall).toHaveAttribute("aria-rowspan", "2");
    const box = (await tall.boundingBox())!;
    expect(Math.abs(box.height - one.height)).toBeLessThan(3);
    // One chip, for the row hidden by hand; filtered rows have none
    await expect(page.locator(".sx-showchip.is-row")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Show row 4" })).toBeVisible();
    await page.screenshot({ path: "test-results/filter-mixed-filtered.png" });

    // The filter is no part of the file: the hidden row and the merges are as they were
    expect(await readSheetFile(OWNER, apiPath)).toBe(MIXED);

    // Select all brings the rows back, the wrapped merge with them
    await page.getByTestId("filter-1").click();
    await menu.getByRole("menuitem", { name: /^rood/ }).click();
    await page.keyboard.press("Escape");
    await expect.poll(() => visibleRows(page)).toEqual([1, 2, 3, 5, 6]);
    await expect(wide).toHaveClass(/is-wrap/);
    const over = await wide.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(over).toBeLessThanOrEqual(1);
    await page.screenshot({ path: "test-results/filter-mixed-cleared.png" });

    // Show row 4 from its chip: it joins the rows, and the filter is still off the file
    await page.getByRole("button", { name: "Show row 4" }).click();
    await expect.poll(() => visibleRows(page)).toEqual([1, 2, 3, 4, 5, 6]);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});

test("delete rows across a filtered row leaves that row alone", async ({ page }) => {
  const apiPath = `${TEAM_ROOT}/e2e-filter-delete-${Date.now()}.ycsv`;
  const rows = [
    ["appel", "rood"],
    ["peer", "groen"],
    ["kers", "rood"],
    ["pruim", "paars"],
  ];
  await putSheet(OWNER, apiPath, ycsv("blad", [{ ref: "naam" }, { ref: "kleur" }], rows));
  try {
    await openSheet(page, apiPath);
    await page.getByRole("button", { name: "Filter rows" }).click();
    await page.getByTestId("filter-1").click();
    const menu = page.getByRole("menu");
    // Switch groen off: row 2 is hidden by the filter
    await menu.getByRole("menuitem", { name: /^groen/ }).click();
    await page.keyboard.press("Escape");
    await expect.poll(() => visibleRows(page)).toEqual([1, 3, 4]);
    // Select rows 1 to 3 by their headers and delete them
    await page
      .getByRole("rowheader", { name: /^(Row )?1$/ })
      .first()
      .click();
    await page
      .getByRole("rowheader", { name: /^(Row )?3$/ })
      .first()
      .click({ modifiers: ["Shift"] });
    await page
      .getByRole("rowheader", { name: /^(Row )?3$/ })
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Delete (\d+ rows|row)/ }).click();
    // Rows 1 and 3 are gone; the filtered row survives, and shows again with the filter off
    await page.getByRole("button", { name: "Clear all filters" }).click();
    await expect.poll(() => visibleRows(page)).toEqual([1, 2]);
    expect([await shown(cellAt(page, 1, 1)), await shown(cellAt(page, 2, 1))]).toEqual([
      "peer",
      "pruim",
    ]);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
