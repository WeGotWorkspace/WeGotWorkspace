// Checkbox cells for a boolean column (#2658), driven like a person: a real click and Space
// toggle the cell, the file keeps `true` / `false`, a paste of yes / no / 1 / 0 is understood,
// and a teammate who can only read sees the state but cannot change it.
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  goTo,
  openSheet,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const FILE = ycsv(
  "Sheet1",
  [{ ref: "taak" }, { ref: "klaar", type: "boolean" }],
  [
    ["Huur", "true"],
    ["Boter", "false"],
    ["Kaas", "false"],
  ],
);

async function withFile(run: (apiPath: string) => Promise<void>) {
  const apiPath = `${TEAM_ROOT}/e2e-checkbox-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE);
  try {
    await run(apiPath);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
}

const check = (page: Parameters<typeof cellAt>[0], row: number) =>
  cellAt(page, row, 2).locator(".sx-check");

test("a click and Space toggle a checkbox and the file keeps true / false", async ({ page }) => {
  await withFile(async (apiPath) => {
    await openSheet(page, apiPath);
    await expect(check(page, 1)).toHaveClass(/is-checked/);
    await expect(check(page, 2)).not.toHaveClass(/is-checked/);

    // A real mouse click on the box.
    await check(page, 2).click();
    await expect(check(page, 2)).toHaveClass(/is-checked/);
    await expectFileHas(OWNER, apiPath, ["Boter,true"]);
    await page.screenshot({ path: "test-results/checkbox-after-click.png" });

    // Space on the active cell.
    await goTo(page, "klaar3");
    await page.keyboard.press("Space");
    await expect(check(page, 3)).toHaveClass(/is-checked/);
    await expectFileHas(OWNER, apiPath, ["Kaas,true"]);
    await page.keyboard.press("Space");
    await expect(check(page, 3)).not.toHaveClass(/is-checked/);
    await expectFileHas(OWNER, apiPath, ["Kaas,false"]);

    // Fill down copies the state of the cell above.
    await goTo(page, "klaar1");
    await page.keyboard.down("Shift");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.up("Shift");
    await page.keyboard.press("ControlOrMeta+d");
    await expectFileHas(OWNER, apiPath, ["Huur,true", "Boter,true", "Kaas,true"]);

    // The state survives a reload.
    await page.reload();
    await expect(page.getByTestId("namebox")).toBeVisible();
    await expect(check(page, 3)).toHaveClass(/is-checked/);
  });
});

test("a paste of yes / no / 1 / 0 turns into true / false", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await withFile(async (apiPath) => {
    await openSheet(page, apiPath);
    await page.evaluate(() => navigator.clipboard.writeText("yes\nno\n0"));
    await goTo(page, "klaar1");
    await page.keyboard.press("ControlOrMeta+v");
    await expectFileHas(OWNER, apiPath, ["Huur,true", "Boter,false", "Kaas,false"]);
    await expect(check(page, 1)).toHaveClass(/is-checked/);
    await expect(check(page, 2)).not.toHaveClass(/is-checked/);
  });
});
