// Hide and show rows, columns and sheets (#2657), driven with real mouse input: a header drag,
// a shift-click and a row-number drag each offer "Hide N …", and the chip menu on the border of
// a hidden run stays open while items are shown.
import { expect, test } from "./helpers/live-test";
import { openSheet, OWNER, putSheet, removeSheet, TEAM_ROOT, ycsv } from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const COLUMNS = ["naam", "aantal", "prijs", "btw", "totaal", "notitie"].map((ref) => ({ ref }));
const ROWS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => COLUMNS.map((c) => `${c.ref}${n}`));

test.describe("Sheets hide and show", () => {
  test("hide several columns and rows at once; the chip menu stays open", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-hide-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, ycsv("blad", COLUMNS, ROWS));
    try {
      await openSheet(page, apiPath);
      const colhead = (i: number) => page.getByTestId(`colhead-${i}`);
      const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
      const box = async (l: ReturnType<typeof colhead>) => (await l.boundingBox())!;

      // Header drag across three columns, right-click inside, hide.
      const a = await box(colhead(0));
      const c = await box(colhead(2));
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 6 });
      await page.mouse.up();
      const b = await box(colhead(1));
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: "right" });
      await menuItem("Hide 3 columns").click();
      const chip = page.getByRole("button", { name: "Show 3 columns" });
      await expect(chip).toBeVisible();

      // The menu stays open across two picks.
      await chip.click();
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await menu.getByRole("menuitem", { name: "aantal", exact: true }).click();
      await expect(menu).toBeVisible();
      await menu.getByRole("menuitem", { name: "prijs", exact: true }).click();
      await expect(menu).toBeVisible();
      await menu.getByRole("menuitem", { name: "Show all" }).click();
      await expect(menu).toHaveCount(0);

      // Shift-click across headers (columns A to E, none hidden now): count follows.
      await colhead(0).click();
      await colhead(4).click({ modifiers: ["Shift"] });
      await page.mouse.click((await box(colhead(2))).x + 20, (await box(colhead(2))).y + 10, {
        button: "right",
      });
      await expect(menuItem("Hide 5 columns")).toBeVisible();
      await page.keyboard.press("Escape");

      // Row-number drag across three rows.
      const rows = page.getByRole("rowheader");
      const r1 = (await rows.nth(0).boundingBox())!;
      const r3 = (await rows.nth(2).boundingBox())!;
      await page.mouse.move(r1.x + r1.width / 2, r1.y + r1.height / 2);
      await page.mouse.down();
      await page.mouse.move(r3.x + r3.width / 2, r3.y + r3.height / 2, { steps: 6 });
      await page.mouse.up();
      const r2 = (await rows.nth(1).boundingBox())!;
      await page.mouse.click(r2.x + r2.width / 2, r2.y + r2.height / 2, { button: "right" });
      await menuItem("Hide 3 rows").click();
      await expect(page.getByRole("button", { name: /Show 3 rows/ })).toBeVisible();
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("hidden state is shared with everyone who opens the file", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-hide-shared-${Date.now()}.ycsv`;
    const cols = COLUMNS.map((c) => `      - ref: ${c.ref}`).join("\n");
    const csv = [COLUMNS.map((c) => c.ref), ...ROWS].map((row) => row.join(",")).join("\n");
    await putSheet(
      OWNER,
      apiPath,
      `---\nsheets:\n  - ref: blad\n    header: true\n    columns:\n${cols}\n  - ref: tweede\n    header: true\n    columns:\n      - ref: z\n---\n${csv}\n---\nz\n1\n`,
    );
    const second = await page.context().newPage();
    try {
      await openSheet(page, apiPath);
      // Hide column prijs and row 2 through the header context menus.
      await page
        .getByRole("columnheader", { name: "prijs", exact: true })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Hide column", exact: true }).click();
      await page.getByRole("rowheader", { name: "2", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Hide row", exact: true }).click();
      await expect(page.getByRole("button", { name: "Show prijs" })).toBeVisible();

      // Another page on the same account sees both, and can show the column again.
      await openSheet(second, apiPath);
      await expect(second.getByRole("button", { name: "Show prijs" })).toBeVisible();
      await expect(second.getByRole("button", { name: "Show row 2" })).toBeVisible();
      await expect(second.getByRole("columnheader", { name: "prijs", exact: true })).toHaveCount(0);
      await second.getByRole("button", { name: "Show prijs" }).click();
      await expect(second.getByRole("columnheader", { name: "prijs", exact: true })).toBeVisible();
      // The first page follows without a reload.
      await expect(page.getByRole("columnheader", { name: "prijs", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Show prijs" })).toHaveCount(0);

      // After a reload the row is still hidden and the column visible.
      await page.reload();
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("button", { name: "Show row 2" })).toBeVisible();
      await expect(page.getByRole("columnheader", { name: "prijs", exact: true })).toBeVisible();

      // A sheet hidden from the sidebar is listed apart after a reload, and can be shown.
      await page.getByRole("button", { name: "Actions for tweede" }).click();
      await page.getByRole("menuitem", { name: "Hide", exact: true }).click();
      await page.reload();
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("Hidden sheets")).toBeVisible();
      await page.getByRole("button", { name: "Actions for tweede" }).click();
      await page.getByRole("menuitem", { name: "Show", exact: true }).click();
      await expect(page.getByText("Hidden sheets")).toHaveCount(0);
    } finally {
      await second.close();
      await removeSheet(OWNER, apiPath);
    }
  });
});
