import { expect, test, type Page } from "@playwright/test";
import { clickCell, expectCellText } from "./helpers";

/**
 * Spike 12: column formulas in the integrated grid. Seed: totaal = aantal*prijs, incl =
 * totaal*(1+btw), saldo = OFFSET(saldo,-1,0)+totaal (row 1 an exception), a hand-typed
 * value (Kaas, totaal 5), an empty row and a total row (SUM) as exceptions.
 */
async function type(page: Page, r: number, c: number, text: string) {
  await clickCell(page, r, c);
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

test.describe("12 · column formulas", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`/iframe.html?id=spike-6-cell-ux--column-formulas&viewMode=story`);
    await expect(page.getByTestId("grid")).toBeVisible();
    await page.waitForFunction(() => !!window.__sheet);
  });

  test("computed cells, empty row, exceptions marked, ƒ on the header", async ({ page }) => {
    await expect(page.getByTestId("colformula-3")).toBeVisible();
    await expect(page.getByTestId("colformula-0")).toHaveCount(0);
    await expectCellText(page, 0, 3, "1.35");
    await expectCellText(page, 3, 3, ""); // empty row: no value
    await expectCellText(page, 4, 3, "5"); // hand-typed exception
    await expect(page.locator('[id$="-cell-4-3"]')).toHaveClass(/is-override/);
    await expect(page.locator('[id$="-cell-1-3"]')).not.toHaveClass(/is-override/);
    await expectCellText(page, 2, 5, "6.72"); // running balance 1.35 + 2.99 + 2.38
  });

  test("typing into the empty row switches the formulas on; the file stays one formula per column", async ({ page }) => {
    await type(page, 3, 1, "2");
    await type(page, 3, 2, "10");
    await expectCellText(page, 3, 3, "20");
    await expectCellText(page, 3, 5, "26.72");
    const text = await page.evaluate(() => window.__sheet!.serialize());
    expect(text).toContain("formula: =aantal*prijs");
    expect(text).toContain("\n,2,10,,,\n");
  });

  test("a different formula in one cell: keep as exception, or use it for the whole column", async ({ page }) => {
    await type(page, 0, 3, "=aantal1*prijs1*2");
    await expect(page.getByTestId("colformula-prompt")).toBeVisible();
    await expectCellText(page, 0, 3, "2.7");
    await expectCellText(page, 1, 3, "2.99");
    await page.getByTestId("colformula-apply").click();
    await expect(page.getByTestId("colformula-prompt")).toHaveCount(0);
    await expectCellText(page, 1, 3, "5.98");
    await expectCellText(page, 4, 3, "5"); // the typed value stays an exception
    const text = await page.evaluate(() => window.__sheet!.serialize());
    expect(text).toContain("formula: =aantal*prijs*2");
    expect(text).toContain("Appels,3,0.45,,,");
  });

  test("Delete on a computed cell leaves it blank; Delete again brings the formula back", async ({ page }) => {
    await clickCell(page, 1, 3);
    await page.keyboard.press("Delete");
    await expectCellText(page, 1, 3, "");
    await expect(page.locator('[id$="-cell-1-3"]')).toHaveClass(/is-override/);
    await page.keyboard.press("Delete");
    await expectCellText(page, 1, 3, "2.99");
  });
});
