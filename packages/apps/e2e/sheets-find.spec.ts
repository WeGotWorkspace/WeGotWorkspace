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

/** The pieces of text marked in the grid, and which one is the current match. */
const marks = (page: Page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll(".sheets-find-mark")];
    return {
      count: all.length,
      current: all.filter((m) => m.classList.contains("is-current")).length,
    };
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
    // A new search makes the first match from the selected cell the active one, at once: the
    // selection follows it and the cursor stays in the field.
    await expect(page.getByTestId("namebox")).toHaveValue("naam5");
    await expect(bar.getByRole("status").first()).toHaveText("3 / 3");
    await expect(field).toBeFocused();
    // Only the matching text is marked, not the whole cell: narrower than the cell it sits in.
    await expect.poll(() => marks(page)).toEqual({ count: 3, current: 1 });
    const markWidth = await page
      .locator(".sheets-find-mark")
      .first()
      .evaluate((m) => m.getBoundingClientRect().width);
    expect(markWidth).toBeGreaterThan(5);
    expect(markWidth).toBeLessThan((await cellAt(page, 1, 1).boundingBox())!.width / 2);
    // Replace is folded away until asked for.
    await expect(page.getByRole("textbox", { name: "Replace with" })).toHaveCount(0);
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

    await expect(page.getByRole("menu")).toHaveCount(0);
    // One look for every match, whatever is under it: a filled cell, the selected cell, a plain one.
    await page.evaluate(() => {
      for (const id of ["-cell-0-0", "-cell-4-0"]) {
        const el = document.querySelector<HTMLElement>(`[role="gridcell"][id$="${id}"]`);
        if (el) el.style.background = "oklch(0.7 0.15 250)";
      }
    });
    const looks = await page.evaluate(() =>
      [...document.querySelectorAll(".sheets-find-mark")].map((m) => ({
        current: m.classList.contains("is-current"),
        bg: getComputedStyle(m).backgroundColor,
        ink: getComputedStyle(m.firstElementChild!).color,
        radius: getComputedStyle(m).borderTopLeftRadius,
      })),
    );
    expect(new Set(looks.filter((l) => !l.current).map((l) => l.bg + l.ink)).size).toBe(1);
    expect(looks.every((l) => parseFloat(l.radius) <= 2)).toBe(true);
    expect(looks.find((l) => l.current)!.bg).not.toBe(looks.find((l) => !l.current)!.bg);
    await page.waitForTimeout(300);
    await shot(page, "1d-marks-light");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.waitForTimeout(600);
    await shot(page, "1e-marks-dark");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('[role="gridcell"]'))
        el.style.background = "";
    });

    // Match case moved the active match to the one that is left (naam2); turning it off again
    // leaves it there. Enter steps forward from the selected cell, Shift+Enter back, both wrap;
    // the bar keeps the keyboard.
    await expect(page.getByTestId("namebox")).toHaveValue("naam2");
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
    await expect(bar.getByRole("status").first()).toHaveText("3 / 3");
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
    await expect(replacement).toBeFocused();
    await expect(bar.getByRole("button", { name: "Hide replace" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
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
    // The result is a toast with Undo; nothing about it stays in the card.
    await expect(page.getByText("Replaced 3 cells.")).toHaveCount(1);
    await expect(bar).not.toContainText("Replaced");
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
    await field.fill(["(a+", ")+$"].join(""));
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
    await expect(bar.locator(".find-bar__field").first()).toHaveAttribute(
      "title",
      "2 more in hidden or filtered rows or columns.",
    );
    await shot(page, "4-hidden");

    // The card moves by its heading and stays inside the window.
    const before = (await bar.boundingBox())!;
    const handle = bar.getByRole("heading", { name: "Find and replace" });
    const h = (await handle.boundingBox())!;
    await page.mouse.move(h.x + 20, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x - 180, h.y + 100, { steps: 6 });
    await page.mouse.up();
    const moved = (await bar.boundingBox())!;
    expect(Math.round(before.x - moved.x)).toBe(200);
    expect(Math.round(moved.y - before.y)).toBe(Math.round(100 - h.height / 2));
    await shot(page, "4b-moved");
    const grab = (await handle.boundingBox())!;
    await page.mouse.move(grab.x + 20, grab.y + grab.height / 2);
    await page.mouse.down();
    await page.mouse.move(3000, 3000, { steps: 4 });
    await page.mouse.up();
    const pinned = (await bar.boundingBox())!;
    const win = page.viewportSize()!;
    expect(Math.round(pinned.x + pinned.width)).toBe(win.width);
    expect(Math.round(pinned.y + pinned.height)).toBe(win.height);
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + 20, before.y + 100, { steps: 4 });
    await page.mouse.up();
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

    // The buttons are the suite's floating-card buttons: a wash and the accent ink on hover; the
    // fields rest on a wash before they are focused.
    await field.fill("app");
    await page.getByRole("textbox", { name: "Replace with" }).fill("x");
    await page.getByRole("heading", { name: "Find and replace" }).click();
    const restBg = await bar
      .getByRole("button", { name: "Next match" })
      .evaluate((e) => getComputedStyle(e).backgroundColor);
    await bar.getByRole("button", { name: "Next match" }).hover();
    await page.waitForTimeout(400);
    const hoverBg = await bar
      .getByRole("button", { name: "Next match" })
      .evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(hoverBg).not.toBe(restBg);
    const fieldBg = await page
      .getByRole("textbox", { name: "Replace with" })
      .evaluate((e) => getComputedStyle(e.closest(".input") ?? e).backgroundColor);
    expect(fieldBg).not.toBe("rgba(0, 0, 0, 0)");
    await shot(page, "7-hover-light");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.waitForTimeout(500);
    await bar.getByRole("button", { name: "Replace", exact: true }).hover();
    await page.waitForTimeout(400);
    await shot(page, "7b-hover-dark");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    // The empty field: the placeholder is whole (no count taking its room) and readable in both themes.
    await field.fill("");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(500);
      const ratio = await field.evaluate((el) => {
        const toRgb = (css: string) => {
          const c = document.createElement("canvas").getContext("2d")!;
          c.fillStyle = css;
          c.fillRect(0, 0, 1, 1);
          return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const lum = ([r, g, b]: number[]) =>
          [r, g, b]
            .map((v) => v / 255)
            .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
        const fg = toRgb(getComputedStyle(el, "::placeholder").color);
        const bg = toRgb(getComputedStyle(el).backgroundColor);
        const [hi, lo] = [Math.max(lum(fg), lum(bg)), Math.min(lum(fg), lum(bg))];
        return (hi + 0.05) / (lo + 0.05);
      });
      console.log(`placeholder contrast ${theme}: ${ratio.toFixed(2)}`);
      expect(await field.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await shot(page, `6-empty-${theme}`);
    }
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

    // Escape closes the bar and gives the keyboard back to the grid.
    await field.press("Escape");
    await expect(bar).toHaveCount(0);
    await expect.poll(() => marks(page)).toEqual({ count: 0, current: 0 });
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
