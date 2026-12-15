// Merged cells (#2661), the way a person does them: select with the mouse, merge from the
// format bar and the context menu, type into a merge, walk over it with the arrows, split
// it, sort around it. Every result is checked on screen and in the file on the server.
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
} from "./helpers/sheets-live";
import { readDoc } from "./helpers/docs-matrix";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test.describe.configure({ timeout: 120_000 });

const FILE = (merges: string[]) =>
  [
    "---",
    "sheets:",
    "  - ref: blad",
    "    header: true",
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
  page: Page,
  merges: string[],
  run: (apiPath: string) => Promise<void>,
): Promise<void> {
  const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE(merges));
  try {
    await openSheet(page, apiPath);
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

test.describe("Sheets merged cells", () => {
  test("a merge in the file is drawn across its cells, and clicking inside selects its top-left cell", async ({
    page,
  }) => {
    await withSheet(page, ["naam2:prijs3"], async () => {
      const one = (await cellAt(page, 1, 1).boundingBox())!;
      const merged = cellAt(page, 2, 1);
      await expect(merged).toHaveAttribute("aria-colspan", "2");
      await expect(merged).toHaveAttribute("aria-rowspan", "2");
      const box = (await merged.boundingBox())!;
      expect(box.height).toBeGreaterThan(one.height * 1.9);
      expect(box.width).toBeGreaterThan(one.width * 1.5);
      // The covered cells are not drawn.
      await expect(cellAt(page, 3, 1)).toHaveCount(0);
      await expect(cellAt(page, 2, 2)).toHaveCount(0);
      await page.screenshot({ path: "test-results/merge-1-drawn.png" });
      // A click in its lower right corner selects the top-left cell.
      await page.mouse.click(box.x + box.width - 8, box.y + box.height - 8);
      await expect(page.getByTestId("namebox")).toHaveValue("naam2:prijs3");
      await page.keyboard.press("ArrowDown");
      await expect(page.getByTestId("namebox")).toHaveValue("naam4");
      await page.keyboard.press("ArrowUp");
      await expect(page.getByTestId("namebox")).toHaveValue("naam2:prijs3");
    });
  });

  test("a merge across rows of different heights is as tall as those rows together", async ({
    page,
  }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-heights-${Date.now()}.ycsv`;
    await putSheet(
      OWNER,
      apiPath,
      FILE(["naam1:prijs2"]).replace(
        "    merges:",
        '    row_heights:\n      "1": 110\n    merges:',
      ),
    );
    try {
      await openSheet(page, apiPath);
      const merged = cellAt(page, 1, 1);
      await expect(merged).toHaveAttribute("aria-rowspan", "2");
      const row1 = (await cellAt(page, 1, 3).boundingBox())!;
      const row2 = (await cellAt(page, 2, 3).boundingBox())!;
      expect(row1.height).toBeGreaterThan(100);
      const box = (await merged.boundingBox())!;
      expect(Math.abs(box.height - (row1.height + row2.height))).toBeLessThan(3);
      // A click on its lower half still selects the whole merge, and the editor covers it.
      await page.mouse.click(box.x + box.width - 30, box.y + box.height - 20);
      await expect(page.getByTestId("namebox")).toHaveValue("naam1:prijs2");
      await page.mouse.dblclick(box.x + box.width - 30, box.y + box.height - 20);
      const input = page.locator(".sx-input-wrap input, .sx-input-wrap textarea").first();
      await expect(input).toBeVisible();
      const editor = (await input.boundingBox())!;
      expect(Math.abs(editor.height - box.height)).toBeLessThan(3);
      await page.screenshot({ path: "test-results/merge-11-row-heights.png" });
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("a wrapped merge keeps wrapping its text over the merged width", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-wrap-${Date.now()}.ycsv`;
    const long = "Een lange notitie die niet op een regel past en dus over meerdere regels loopt";
    await putSheet(
      OWNER,
      apiPath,
      FILE(["naam1:prijs1"])
        .replace("      - ref: naam\n", "      - ref: naam\n        style:\n          wrap: true\n")
        .replace("Kaas,4.5,1", `"${long}",,1`),
    );
    try {
      await openSheet(page, apiPath);
      const merged = cellAt(page, 1, 1);
      await expect(merged).toHaveAttribute("aria-colspan", "2");
      await expect(merged).toHaveClass(/is-wrap/);
      const css = await merged.evaluate((el) => {
        const st = getComputedStyle(el);
        return {
          white: st.whiteSpace,
          line: st.lineHeight,
          over: el.scrollHeight - el.clientHeight,
        };
      });
      expect(css.white).toBe("pre-wrap");
      expect(css.line).toBe("20px");
      expect(css.over).toBeLessThanOrEqual(1);
      await page.screenshot({ path: "test-results/merge-12-wrap.png" });
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("a merge across a hidden row is as tall as the rows that show", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-hidden-${Date.now()}.ycsv`;
    await putSheet(
      OWNER,
      apiPath,
      FILE(["naam1:prijs3"]).replace("    merges:", "    hidden_rows:\n      - 2\n    merges:"),
    );
    try {
      await openSheet(page, apiPath);
      const merged = cellAt(page, 1, 1);
      await expect(merged).toHaveAttribute("aria-rowspan", "3");
      const one = (await cellAt(page, 1, 3).boundingBox())!;
      const box = (await merged.boundingBox())!;
      // Rows 1 and 3 show; row 2 has no height.
      expect(Math.abs(box.height - 2 * one.height)).toBeLessThan(3);
      await page.mouse.click(box.x + box.width - 30, box.y + box.height - 12);
      await expect(page.getByTestId("namebox")).toHaveValue("naam1:prijs3");
      // Arrow down leaves the merge and lands on row 4, past the hidden row.
      await page.keyboard.press("ArrowDown");
      await expect(page.getByTestId("namebox")).toHaveValue("naam4");
      await page.screenshot({ path: "test-results/merge-13-hidden-row.png" });
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("a merge whose top row is hidden is drawn from the first visible row", async ({ page }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-hidden-top-${Date.now()}.ycsv`;
    await putSheet(
      OWNER,
      apiPath,
      FILE(["naam1:prijs3"]).replace("    merges:", "    hidden_rows:\n      - 1\n    merges:"),
    );
    try {
      await openSheet(page, apiPath);
      const merged = cellAt(page, 2, 1);
      await expectShown(page, 2, 1, "Kaas");
      const one = (await cellAt(page, 2, 3).boundingBox())!;
      const box = (await merged.boundingBox())!;
      // Rows 2 and 3 show; row 1 has no height.
      expect(Math.abs(box.height - 2 * one.height)).toBeLessThan(3);
      await page.mouse.click(box.x + box.width - 30, box.y + box.height - 12);
      await expect(page.getByTestId("namebox")).toHaveValue("naam1:prijs3");
      await page.keyboard.type("hoi");
      await page.keyboard.press("Enter");
      await expectShown(page, 2, 1, "hoi");
      await page.reload();
      await expectShown(page, 2, 1, "hoi");
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("a merge over a yes/no column is one checkbox that toggles the top-left value", async ({
    page,
  }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-merge-check-${Date.now()}.ycsv`;
    const file = [
      "---",
      "sheets:",
      "  - ref: blad",
      "    header: true",
      "    columns:",
      "      - ref: taak",
      "      - ref: klaar",
      "        type: boolean",
      "    merges:",
      "      - klaar1:klaar2",
      "---",
      "taak,klaar",
      "Huur,false",
      "Boter,",
      "Kaas,true",
      "",
    ].join("\n");
    await putSheet(OWNER, apiPath, file);
    try {
      await openSheet(page, apiPath);
      const merged = cellAt(page, 1, 2);
      await expect(merged).toHaveAttribute("aria-rowspan", "2");
      await expect(merged.locator(".sx-check")).toHaveCount(1);
      await expect(merged.locator(".sx-check")).not.toHaveClass(/is-checked/);
      // A real mouse click on the box (the merge is taller than its row, so no locator click).
      const box = (await merged.locator(".sx-check").boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(merged.locator(".sx-check")).toHaveClass(/is-checked/);
      await expectFileHas(OWNER, apiPath, ["Huur,true"]);
      await page.screenshot({ path: "test-results/merge-15-checkbox.png" });
    } finally {
      await removeSheet(OWNER, apiPath);
    }
  });

  test("merge from the format bar over empty cells, type into it, reload, split from the menu", async ({
    page,
  }) => {
    await withSheet(page, [], async (apiPath) => {
      await dragSelect(page, [2, 2], [2, 3]);
      await page.getByRole("button", { name: "Merge cells" }).click();
      await expect(cellAt(page, 2, 2)).toHaveAttribute("aria-colspan", "2");
      await expectFileHas(OWNER, apiPath, ["    merges:", "      - prijs2:aantal2"]);
      await cellAt(page, 2, 2).click();
      await page.keyboard.type("Totaal");
      await page.keyboard.press("Enter");
      await expectShown(page, 2, 2, "Totaal");
      await page.screenshot({ path: "test-results/merge-2-typed.png" });
      await page.reload();
      await expect(cellAt(page, 2, 2)).toHaveAttribute("aria-colspan", "2");
      await expectShown(page, 2, 2, "Totaal");
      await cellAt(page, 2, 2).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Unmerge cells" }).click();
      await expect(cellAt(page, 2, 3)).toHaveCount(1);
      await expect.poll(async () => (await readDoc(OWNER, apiPath)) ?? "").not.toContain("merges");
    });
  });

  test("merging over values asks first, keeps the top-left value and clears the rest", async ({
    page,
  }) => {
    await withSheet(page, [], async (apiPath) => {
      await dragSelect(page, [1, 1], [1, 3]);
      await page.getByRole("button", { name: "Merge cells" }).click();
      await expect(page.getByRole("alertdialog")).toContainText("2 other cells have values");
      await page.screenshot({ path: "test-results/merge-3-confirm.png" });
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(cellAt(page, 1, 2)).toHaveCount(1);
      await page.getByRole("button", { name: "Merge cells" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Merge cells" }).click();
      await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-colspan", "3");
      await expectFileHas(OWNER, apiPath, ["Kaas,,"]);
      const text = (await readDoc(OWNER, apiPath)) ?? "";
      expect(text).toContain("naam1:aantal1");
      expect(text).not.toContain("4.5");
    });
  });

  test("sort leaves the rows of a merge in place and says so; insert inside grows it", async ({
    page,
  }) => {
    await withSheet(page, ["naam2:prijs3"], async (apiPath) => {
      await cellAt(page, 4, 1).click({ button: "right" });
      await page.getByRole("menuitem", { name: /Sort sheet Z/ }).click();
      await expect(page.getByText(/merged cells stayed in place/)).toBeVisible();
      await expectShown(page, 1, 1, "Peer");
      await expectShown(page, 2, 1, "Brood");
      await expectShown(page, 4, 1, "Kaas");
      await page.screenshot({ path: "test-results/merge-4-sorted.png" });
      await cellAt(page, 3, 3).click({ button: "right" });
      await page.getByRole("menuitem", { name: /Insert 1 row above/ }).click();
      await expectFileHas(OWNER, apiPath, ["      - naam2:prijs4"]);
    });
  });

  test("a second tab sees the merge", async ({ page, context }) => {
    await withSheet(page, [], async (apiPath) => {
      const other = await context.newPage();
      await openSheet(other, apiPath);
      await dragSelect(page, [2, 2], [3, 3]);
      await page.getByRole("button", { name: "Merge cells" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Merge cells" }).click();
      await expect(cellAt(other, 2, 2)).toHaveAttribute("aria-rowspan", "2");
      await goTo(page, "naam1");
    });
  });

  test("the Excel export carries the merge, and LibreOffice reads it as one cell", async ({
    page,
  }) => {
    test.skip(!process.env.WGW_E2E_SOFFICE, "set WGW_E2E_SOFFICE to the soffice binary");
    await withSheet(page, ["naam2:prijs3"], async () => {
      await page.getByRole("button", { name: "More actions" }).click();
      const download = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: /Download as Excel/ }).click();
      const dir = mkdtempSync(path.join(tmpdir(), "merge-xlsx-"));
      const file = path.join(dir, "out.xlsx");
      await (await download).saveAs(file);
      execFileSync(process.env.WGW_E2E_SOFFICE!, [
        "--headless",
        "--convert-to",
        "fods",
        "--outdir",
        dir,
        file,
      ]);
      const xml = readFileSync(path.join(dir, "out.fods"), "utf8");
      expect(xml).toMatch(
        /number-columns-spanned="2"[^>]*number-rows-spanned="2"|number-rows-spanned="2"[^>]*number-columns-spanned="2"/,
      );
    });
  });

  test.describe("a merge is one cell", () => {
    const row2 = (page: Page) => cellAt(page, 2, 2);
    const shot = (page: Page, name: string) =>
      page.screenshot({ path: `test-results/${name}.png` });
    const name = (page: Page) => page.getByTestId("namebox");
    const open = (page: Page, run: (apiPath: string) => Promise<void>) =>
      withSheet(page, ["prijs2:aantal2"], run);

    test("a click on the right half selects the whole merge; double-click edits it across both", async ({
      page,
    }) => {
      await open(page, async () => {
        const box = (await row2(page).boundingBox())!;
        await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
        await expect(name(page)).toHaveValue("prijs2:aantal2");
        await shot(page, "merge-5-click-right-half");
        await page.mouse.dblclick(box.x + box.width - 10, box.y + box.height / 2);
        const editor = page.locator(".sx-input-wrap input, .sx-input-wrap textarea").first();
        await expect(editor).toBeVisible();
        const e = (await editor.boundingBox())!;
        expect(e.x).toBeLessThanOrEqual(box.x + 2);
        expect(e.x + e.width).toBeGreaterThanOrEqual(box.x + box.width - 2);
        await shot(page, "merge-6-double-click-editor");
        await page.keyboard.type("hoi");
        await page.keyboard.press("Enter");
        await expectShown(page, 2, 2, "hoi");
        // Enter moved over the merge to the cell below it, not into the covered cell.
        await expect(name(page)).toHaveValue("prijs3");
      });
    });

    test("typing, Delete, arrows and Tab treat the merge as one step", async ({ page }) => {
      await open(page, async () => {
        await goTo(page, "naam2");
        await page.keyboard.press("ArrowRight");
        await expect(name(page)).toHaveValue("prijs2:aantal2");
        await page.keyboard.type("x");
        await page.keyboard.press("Tab");
        await expectShown(page, 2, 2, "x");
        // The merge is in the last column: Tab has nowhere to go, and never lands on a covered cell.
        await expect(name(page)).toHaveValue("prijs2:aantal2");
        await goTo(page, "naam2");
        await page.keyboard.press("Tab");
        await expect(name(page)).toHaveValue("prijs2:aantal2");
        await page.keyboard.press("Shift+Tab");
        await expect(name(page)).toHaveValue("naam2");
        await cellAt(page, 2, 2).click();
        await page.keyboard.press("Delete");
        await expectShown(page, 2, 2, "");
      });
    });

    test("shift-click and drag that touch a merge take all of it", async ({ page }) => {
      await open(page, async () => {
        await cellAt(page, 1, 1).click();
        await cellAt(page, 2, 2).click({ modifiers: ["Shift"] });
        await expect(name(page)).toHaveValue("naam1:aantal2");
        await shot(page, "merge-7-shift-click");
        await dragSelect(page, [3, 1], [2, 2]);
        await expect(name(page)).toHaveValue("naam2:aantal3");
      });
    });

    test("undo takes the merge back, with the values it cleared", async ({ page }) => {
      await withSheet(page, [], async (apiPath) => {
        // Without values: no question, and Cmd+Z right after the click undoes it.
        await dragSelect(page, [2, 2], [2, 3]);
        await page.getByRole("button", { name: "Merge cells" }).click();
        await expect(cellAt(page, 2, 2)).toHaveAttribute("aria-colspan", "2");
        await page.keyboard.press("ControlOrMeta+z");
        await expect(cellAt(page, 2, 3)).toHaveCount(1);
        await dragSelect(page, [1, 1], [1, 3]);
        await page.getByRole("button", { name: "Merge cells" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Merge cells" }).click();
        await expect(cellAt(page, 1, 1)).toHaveAttribute("aria-colspan", "3");
        await page.waitForTimeout(300);
        await page.keyboard.press("ControlOrMeta+z");
        await expect(cellAt(page, 1, 3)).toHaveCount(1);
        await expectShown(page, 1, 2, "4.5");
        await shot(page, "merge-8-undone");
        await expectFileHas(OWNER, apiPath, ["Kaas,4.5,1"]);
      });
    });

    test("merge, reload and a second tab", async ({ page, context }) => {
      await withSheet(page, [], async (apiPath) => {
        const other = await context.newPage();
        await openSheet(other, apiPath);
        await dragSelect(page, [2, 2], [2, 3]);
        await page.getByRole("button", { name: "Merge cells" }).click();
        await expect(cellAt(other, 2, 2)).toHaveAttribute("aria-colspan", "2");
        await page.reload();
        await expect(row2(page)).toHaveAttribute("aria-colspan", "2");
        await shot(page, "merge-9-reloaded");
        await shot(other, "merge-10-second-tab");
      });
    });
  });
});
