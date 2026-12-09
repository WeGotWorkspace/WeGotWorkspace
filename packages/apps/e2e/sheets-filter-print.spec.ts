// #2654 + #2659: the print follows the person's filter. The Print dialog builds the page that
// gets printed in a hidden frame; this reads that frame: filter on, switched off, and a filter
// next to rows hidden by hand (each has its own switch).
import { expect, test, type Page } from "./helpers/live-test";
import { openSheet, OWNER, putSheet, removeSheet, TEAM_ROOT, ycsv } from "./helpers/sheets-live";

const SHOTS = process.env.SHEETS_FILTER_SHOTS ?? "";
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

test.describe.configure({ timeout: 180_000 });

/** The names (first column) in the printed page. */
async function printed(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const frame = [...document.querySelectorAll("iframe")].find((f) =>
      f.contentDocument?.querySelector("table"),
    );
    return [...(frame?.contentDocument?.querySelectorAll("tbody tr td:first-child") ?? [])].map(
      (td) => td.textContent ?? "",
    );
  });
}

async function openPrint(page: Page) {
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Print" }).click();
  await expect(page.getByRole("dialog", { name: /Print/ })).toBeVisible();
}

test("print follows the filter", async ({ page }) => {
  const name = `e2e-filter-print-${Date.now()}`;
  const apiPath = `${TEAM_ROOT}/${name}.ycsv`;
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

    // No filter: no switch, everything prints
    await openPrint(page);
    expect(await printed(page)).toEqual(["appel", "peer", "kers", "pruim", "banaan", "bes"]);
    await expect(page.getByRole("switch", { name: "Apply filter" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Filter out "rood"
    await page.getByRole("button", { name: "Filter rows" }).click();
    await page.getByTestId("filter-1").click();
    await page.getByRole("menuitem", { name: /^rood/ }).click();
    await page.keyboard.press("Escape");

    await openPrint(page);
    const apply = page.getByRole("switch", { name: "Apply filter" });
    await expect(apply).toBeVisible();
    await expect(apply).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => printed(page)).toEqual(["peer", "pruim", "banaan"]);
    await shot(page, "print-on");

    // Switched off: every row
    await apply.click();
    await expect
      .poll(() => printed(page))
      .toEqual(["appel", "peer", "kers", "pruim", "banaan", "bes"]);
    await apply.click();
    await expect.poll(() => printed(page)).toEqual(["peer", "pruim", "banaan"]);
    await page.keyboard.press("Escape");

    // A filter and a row hidden by hand: two switches, each on its own rows
    await page
      .getByRole("rowheader", { name: /^(Row )?4$/ })
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide row" }).click();
    await openPrint(page);
    await expect.poll(() => printed(page)).toEqual(["peer", "banaan"]);
    await page.getByRole("switch", { name: "Apply filter" }).click();
    await expect.poll(() => printed(page)).toEqual(["appel", "peer", "kers", "banaan", "bes"]);
    await page.getByRole("switch", { name: "Apply filter" }).click();
    await page.getByRole("switch", { name: "Skip hidden columns and rows" }).click();
    await expect.poll(() => printed(page)).toEqual(["peer", "pruim", "banaan"]);
    await shot(page, "print-both");
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
