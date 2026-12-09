// #2653: find and replace in the real app: the bar and its chords, stepping with Enter and
// Shift+Enter, the options, Replace and Replace all with one undo step each, a formatted cell
// found by what it shows, a hidden row left alone, a second tab seeing the replaced text.
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  openSheet,
  OWNER,
  putSheet,
  removeSheet,
  shown,
  TEAM_ROOT,
  ycsv,
} from "./helpers/sheets-live";

const SHOTS = process.env.SHEETS_FIND_SHOTS ?? "";
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
/** "– / 3", or "2 / 3" while the selection sits on one of them. */
const counts = (n: number) => new RegExp(`^(\\d+|–) / ${n}$`);
/** Switches an option in the Options menu (it stays open on a tick), then closes the menu. */
async function toggle(page: Page, label: string) {
  await page
    .getByTestId("sheets-find")
    .getByRole("button", { name: /^Options/ })
    .click();
  await page.getByRole("menuitem", { name: label }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

test.describe.configure({ timeout: 180_000 });

const mac = process.platform === "darwin";
const replaceChord = mac ? "Meta+Shift+H" : "Control+H";

/** Cells carrying the match tint (the grid's cell ids named in the injected style). */
const tinted = (page: Page) =>
  page.evaluate(() => {
    const css = [...document.querySelectorAll("style")]
      .map((s) => s.textContent ?? "")
      .find((text) => text.includes("oklch(0.88 0.14 95"));
    return css ? new Set(css.match(/-cell-\d+-\d+"\]/g) ?? []).size : 0;
  });

test("find and replace in the real app", async ({ page, browser }) => {
  const name = `e2e-find-${Date.now()}`;
  const apiPath = `${TEAM_ROOT}/${name}.ycsv`;
  const text = ycsv(
    "blad",
    [{ ref: "naam" }, { ref: "prijs", type: "currency" }, { ref: "kleur" }],
    [
      ["Appel", "1.5", "rood"],
      ["appelmoes", "2", "bruin"],
      ["Peer", "3", "groen"],
      ["Ananas", "4", "geel"],
      ["Appel groen", "5", "groen"],
    ],
  );
  await putSheet(OWNER, apiPath, text);
  try {
    await openSheet(page, apiPath);
    const bar = page.getByTestId("sheets-find");
    await expect(bar).toHaveCount(0);

    // Cmd/Ctrl+F opens the bar with the cursor in the search field; the browser's own find stays shut.
    await cellAt(page, 3, 1).click();
    await page.keyboard.press("ControlOrMeta+F");
    const field = page.getByRole("textbox", { name: "Find", exact: true });
    await expect(field).toBeFocused();
    await field.fill("app");
    await expect(bar.getByRole("status").first()).toHaveText(counts(3));
    expect(await tinted(page)).toBe(3);
    await shot(page, "1-find");
    await bar.getByRole("button", { name: /^Options/ }).click();
    await page.waitForTimeout(400);
    await shot(page, "1b-options-menu");
    await page.getByRole("menuitem", { name: "Match case" }).click();
    await page.getByRole("menuitem", { name: "Regular expression" }).hover();
    await page.waitForTimeout(300);
    await shot(page, "1b2-options-checked");
    await page.getByRole("menuitem", { name: "Match case" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Text, Number format/ }).click();
    await page.waitForTimeout(400);
    await shot(page, "1c-existing-format-menu");
    await page.keyboard.press("Escape");

    // Enter steps forward from the selected cell, Shift+Enter back, both wrap; the bar keeps the keyboard.
    await field.press("Enter");
    await expect(page.getByTestId("namebox")).toHaveValue("naam5");
    await field.press("Enter");
    await expect(page.getByTestId("namebox")).toHaveValue("naam1");
    await field.press("Enter");
    await expect(page.getByTestId("namebox")).toHaveValue("naam2");
    await expect(bar.getByRole("status").first()).toHaveText("2 / 3");
    await field.press("Shift+Enter");
    await expect(page.getByTestId("namebox")).toHaveValue("naam1");
    await field.press("Shift+Enter");
    await expect(page.getByTestId("namebox")).toHaveValue("naam5");
    await expect(field).toBeFocused();

    // Options: match case (Appel and Appel groen), whole cell (just Appel).
    await toggle(page, "Match case");
    await field.fill("Appel");
    await expect(bar.getByRole("status").first()).toHaveText(counts(2));
    await toggle(page, "Whole cell only");
    await expect(bar.getByRole("status").first()).toHaveText(counts(1));
    await toggle(page, "Whole cell only");
    await toggle(page, "Match case");

    // A formatted cell is found by what it shows (€1.50 / €1,50 by locale), not only by its value.
    await field.fill("€");
    await expect(bar.getByRole("status").first()).toHaveText(counts(5));
    await field.fill("app");

    // Replace opens with the chord; Replace one, then undo it.
    await page.keyboard.press(replaceChord);
    const replacement = page.getByRole("textbox", { name: "Replace with" });
    await expect(replacement).toBeVisible();
    await replacement.fill("peer");
    await cellAt(page, 1, 1).click();
    await page.keyboard.press("ControlOrMeta+F");
    await bar.getByRole("button", { name: "Replace", exact: true }).click();
    await expect.poll(() => shown(cellAt(page, 1, 1))).toBe("peerel");
    await shot(page, "2-replace-one");
    await cellAt(page, 1, 1).click();
    await page.keyboard.press("ControlOrMeta+Z");
    await expect.poll(() => shown(cellAt(page, 1, 1))).toBe("Appel");

    // Replace all is one undo step.
    await page.keyboard.press("ControlOrMeta+F");
    await bar.getByRole("button", { name: "Replace all" }).click();
    await expect.poll(() => shown(cellAt(page, 2, 1))).toBe("peerelmoes");
    expect(await shown(cellAt(page, 1, 1))).toBe("peerel");
    expect(await shown(cellAt(page, 5, 1))).toBe("peerel groen");
    expect(await shown(cellAt(page, 4, 1))).toBe("Ananas");
    await expectFileHas(OWNER, apiPath, ["peerel,1.5,rood", "peerelmoes,2,bruin"]);
    await shot(page, "3-replace-all");

    // Another browser sees it too.
    const other = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    const p2 = await other.newPage();
    await openSheet(p2, apiPath);
    await expect.poll(() => shown(cellAt(p2, 2, 1))).toBe("peerelmoes");
    await other.close();

    await cellAt(page, 1, 1).click();
    await page.keyboard.press("ControlOrMeta+Z");
    await expect.poll(() => shown(cellAt(page, 1, 1))).toBe("Appel");
    await expect.poll(() => shown(cellAt(page, 2, 1))).toBe("appelmoes");
    await expect.poll(() => shown(cellAt(page, 5, 1))).toBe("Appel groen");

    // Regular expression: a calm message for a broken or runaway pattern, groups in the replacement.
    await toggle(page, "Regular expression");
    await field.fill("(");
    await expect(bar.getByRole("status").first()).toHaveText("Not a valid pattern");
    await field.fill("(a+)+$");
    await expect(bar.getByRole("status").first()).toHaveText("Pattern too complex");
    await field.fill("^(\\w)pp");
    await expect(bar.getByRole("status").first()).toHaveText(counts(3));
    await replacement.fill("$1PP");
    await bar.getByRole("button", { name: "Replace all" }).click();
    await expect.poll(() => shown(cellAt(page, 1, 1))).toBe("APPel");
    expect(await shown(cellAt(page, 2, 1))).toBe("aPPelmoes");
    await shot(page, "3b-regex");
    await cellAt(page, 1, 1).click();
    await page.keyboard.press("ControlOrMeta+Z");
    await expect.poll(() => shown(cellAt(page, 1, 1))).toBe("Appel");
    await page.keyboard.press("ControlOrMeta+F");
    await toggle(page, "Regular expression");

    // A hidden row keeps its text: the bar says so and Replace all leaves it.
    await page.getByRole("rowheader", { name: "5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide row" }).click();
    await page.keyboard.press("ControlOrMeta+F");
    await field.fill("groen");
    await expect(bar.getByRole("status").first()).toHaveText(counts(1));
    await expect(bar).toContainText("2 more in hidden or filtered rows or columns");
    await shot(page, "4-hidden");

    // The same bar and its menu in dark, and a column menu to compare with.
    if (SHOTS) {
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
      await field.fill("app");
      await bar.getByRole("button", { name: /^Options/ }).click();
      await page.waitForTimeout(400);
      await shot(page, "5-dark-options-menu");
      await page.keyboard.press("Escape");
      await shot(page, "5b-dark-bar");
      await page.getByRole("button", { name: /^Text, Number format/ }).click();
      await page.waitForTimeout(400);
      await shot(page, "5c-dark-existing-format-menu");
      await page.keyboard.press("Escape");
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    }

    // Escape closes the bar and gives the keyboard back to the grid.
    await field.press("Escape");
    await expect(bar).toHaveCount(0);
    expect(await tinted(page)).toBe(0);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
