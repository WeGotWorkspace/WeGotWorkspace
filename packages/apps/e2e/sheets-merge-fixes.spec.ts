// Merged cells, three fixes of the PR review (#2736), done the way a person does them: two tabs
// of one account merge different ranges at once; "Insert copied rows above" from inside a merge;
// "First row is column names" on a merge that starts in row 1. Results are checked on screen
// and in the file on the server.
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  expectShown,
  openSheet,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
} from "./helpers/sheets-live";
import { readDoc } from "./helpers/docs-matrix";

test.describe.configure({ timeout: 120_000 });

const FILE = (merges: string[], header = true) =>
  [
    "---",
    "sheets:",
    "  - ref: blad",
    `    header: ${header}`,
    "    columns:",
    "      - ref: naam",
    "      - ref: prijs",
    "      - ref: aantal",
    ...(merges.length ? ["    merges:", ...merges.map((m) => `      - ${m}`)] : []),
    "---",
    "naam,prijs,aantal",
    "Kaas,4.5,1",
    "Brood,,",
    "Appel,10,3",
    "Peer,2,4",
    "",
  ].join("\n");

async function withSheet(
  merges: string[],
  header: boolean,
  run: (apiPath: string) => Promise<void>,
): Promise<void> {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-fixes-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE(merges, header));
  try {
    await run(apiPath);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
}

const dragSelect = async (page: Page, from: [number, number], to: [number, number]) => {
  const a = (await cellAt(page, ...from).boundingBox())!;
  const b = (await cellAt(page, ...to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
};

/** Merge from the format bar; the question about cells that hold values is answered with yes. */
const mergeSelected = async (page: Page) => {
  await page.getByRole("button", { name: "Merge cells" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible({ timeout: 1000 }).catch(() => false))
    await ask.getByRole("button", { name: "Merge cells" }).click();
};

test.describe("Sheets merged cells: review fixes", () => {
  test("two tabs merge different ranges and both merges stay", async ({ page, context }) => {
    await withSheet([], true, async (apiPath) => {
      const other = await context.newPage();
      await openSheet(page, apiPath);
      await openSheet(other, apiPath);
      // Offline for both tabs (one browser context): neither merge reaches the other tab
      // until the network is back, so the two edits really are concurrent.
      await context.setOffline(true);
      try {
        await dragSelect(page, [1, 1], [1, 2]);
        await mergeSelected(page);
        await dragSelect(other, [3, 3], [4, 3]);
        await mergeSelected(other);
        await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-colspan", "2");
        await expect(cellAt(other, 3, 3)).toHaveAttribute("aria-rowspan", "2");
      } finally {
        await context.setOffline(false);
      }
      for (const tab of [page, other]) {
        await expect(cellAt(tab, 1, 1)).toHaveAttribute("aria-colspan", "2", { timeout: 30_000 });
        await expect(cellAt(tab, 3, 3)).toHaveAttribute("aria-rowspan", "2", { timeout: 30_000 });
      }
      await expectFileHas(OWNER, apiPath, ["      - naam1:prijs1", "      - aantal3:aantal4"]);
      await page.reload();
      await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-colspan", "2");
      await expect(cellAt(page, 3, 3)).toHaveAttribute("aria-rowspan", "2");
      await page.screenshot({ path: "test-results/merge-fix-5-two-tabs.png" });
    });
  });

  test("insert copied rows from inside a merge goes above it, nothing is lost", async ({
    page,
  }) => {
    await withSheet(["naam2:prijs3"], true, async (apiPath) => {
      await openSheet(page, apiPath);
      await page.locator('[role="row"][aria-rowindex="2"] [role="rowheader"]').click();
      await page.keyboard.press("ControlOrMeta+c");
      // Row 3 is the lower row of the merge: rows inserted there would land inside it.
      await page
        .locator('[role="row"][aria-rowindex="4"] [role="rowheader"]')
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Insert copied rows above" }).click();
      // The copy of row 1 sits above the merge, with all its values; the merge moved down whole.
      await expectShown(page, 2, 1, "Kaas");
      await expectShown(page, 2, 2, "4.5");
      await expectShown(page, 2, 3, "1");
      await expect(cellAt(page, 3, 1)).toHaveAttribute("aria-rowspan", "2");
      await expectFileHas(OWNER, apiPath, ["      - naam3:prijs4"]);
      const text = (await readDoc(OWNER, apiPath)) ?? "";
      expect(text.split("\n").filter((l) => l.startsWith("Kaas,4.5,1"))).toHaveLength(2);
      await page.screenshot({ path: "test-results/merge-fix-6-insert-above.png" });
    });
  });

  test("first row as column names shrinks a merge that starts in row 1, undo restores it", async ({
    page,
  }) => {
    await withSheet(["naam1:naam3"], false, async (apiPath) => {
      await openSheet(page, apiPath);
      await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-rowspan", "3");
      await page.locator(".collection-sidebar-row__select").first().focus();
      await page.keyboard.press("F2");
      await page.getByRole("switch", { name: "First row is column names" }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-rowspan", "2");
      await expectFileHas(OWNER, apiPath, ["      - naam1:naam2"]);
      expect((await readDoc(OWNER, apiPath)) ?? "").not.toContain("naam1:naam3");
      await page.screenshot({ path: "test-results/merge-fix-7-names.png" });
      await page
        .locator('[role="grid"]')
        .first()
        .click({ position: { x: 5, y: 5 } })
        .catch(() => {});
      await page.keyboard.press("ControlOrMeta+z");
      await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-rowspan", "3");
    });
  });
});
