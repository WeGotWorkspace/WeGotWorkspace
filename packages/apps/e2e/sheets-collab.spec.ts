// Sheets real-time collaboration with three peers (#2437): the owner on two devices and a
// teammate edit one Team spreadsheet at once. Each edit, and each formula result that
// depends on another peer's edit, shows on every peer within a few seconds; a peer that
// reloads catches up; the file on the server ends up with all of it; and a write from
// outside the app (a desktop client over WebDAV) is what the next peer to open it sees.
import { expect, test, type Page } from "./helpers/live-test";
import {
  cellAt,
  expectFileHas,
  expectShown,
  goTo,
  openSheet,
  openUser,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
  TEAMMATE,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

/** How long a peer may take to show another peer's edit. */
const SEEN_MS = 10_000;

const COLUMNS = [{ ref: "naam" }, { ref: "aantal" }];
// Rows 3–6 have no aantal yet: the peers write those.
const ROWS = [
  ["appel", "3"],
  ["peer", "4"],
  ["kiwi", ""],
  ["mango", ""],
  ["banaan", ""],
  ["citroen", ""],
];

test.describe("Sheets: three peers edit one spreadsheet", () => {
  test("edits, formulas, a reload and an outside write", async ({ browser }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-collab-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, ycsv("blad", COLUMNS, ROWS));
    const laptop = await openUser(browser, OWNER);
    const phone = await openUser(browser, OWNER);
    const teammate = await openUser(browser, TEAMMATE);
    try {
      const a = await laptop.newPage();
      const b = await teammate.newPage();
      const c = await phone.newPage();
      await openSheet(a, apiPath);
      await openSheet(b, apiPath);
      await openSheet(c, apiPath);
      const peers: Page[] = [a, b, c];
      const everyone = (row: number, column: number, text: string) =>
        Promise.all(peers.map((p) => expectShown(p, row, column, text, SEEN_MS)));

      // A value typed by one peer shows on the other two.
      await typeInto(a, "naam3", "kiwi groen");
      await everyone(3, 1, "kiwi groen");

      // A formula typed by one peer reads a cell another peer changes later.
      await typeInto(c, "aantal4", "=aantal1*10");
      await everyone(4, 2, "30");
      await typeInto(b, "aantal1", "7");
      await everyone(1, 2, "7");
      await everyone(4, 2, "70");

      // Two peers type at the same moment, in different cells: both edits stay.
      await Promise.all([typeInto(a, "aantal5", "2"), typeInto(b, "aantal6", "9")]);
      await everyone(5, 2, "2");
      await everyone(6, 2, "9");

      // The teammate sees where the owner's selection is.
      await goTo(a, "aantal2");
      await expect(b.getByTestId("peer-cursor").first()).toBeVisible({ timeout: SEEN_MS });

      // A peer that reloads gets everything back and keeps editing with the others.
      await b.reload();
      await openSheet(b, apiPath);
      await expectShown(b, 4, 2, "70", SEEN_MS);
      await typeInto(b, "aantal3", "=SUM(aantal1:aantal2)");
      await everyone(3, 2, "11");

      // Everything reaches the file on the server.
      await expectFileHas(OWNER, apiPath, [
        "appel,7",
        "kiwi groen,=SUM(aantal1:aantal2)",
        "mango,=aantal1*10",
        "banaan,2",
        "citroen,9",
      ]);

      // A desktop client changes the file after everyone left: the next peer to open it
      // gets the outside version. (An open peer only sees it on its next join, as in Docs.)
      await Promise.all(peers.map((p) => p.close()));
      const outside = ycsv("blad", COLUMNS, [
        ["appel", "7"],
        ["peer", "4"],
        ["kiwi groen", "=SUM(aantal1:aantal2)"],
        ["mango", "=aantal1*10"],
        ["banaan", "5"],
        ["citroen", "9"],
      ]);
      await putSheet(TEAMMATE, apiPath, outside);
      const back = await teammate.newPage();
      await openSheet(back, apiPath);
      await expectShown(back, 5, 2, "5", SEEN_MS);
      await expectShown(back, 4, 2, "70", SEEN_MS);
      await expect(back.getByText("Changed outside the app")).toHaveCount(0);
    } finally {
      await removeSheet(OWNER, apiPath);
      await Promise.all([laptop.close(), phone.close(), teammate.close()]);
    }
  });

  test("a cell both peers change at once ends the same on both", async ({ browser }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-race-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, ycsv("blad", COLUMNS, ROWS));
    const owner = await openUser(browser, OWNER);
    const teammate = await openUser(browser, TEAMMATE);
    try {
      const a = await owner.newPage();
      const b = await teammate.newPage();
      await openSheet(a, apiPath);
      await openSheet(b, apiPath);
      await Promise.all([typeInto(a, "naam3", "links"), typeInto(b, "naam3", "rechts")]);
      // One wins; both peers agree on which, and the file holds it.
      await expect
        .poll(
          async () => {
            const [x, y] = await Promise.all([
              cellAt(a, 3, 1).evaluate((el) => el.getAttribute("data-text") ?? el.textContent),
              cellAt(b, 3, 1).evaluate((el) => el.getAttribute("data-text") ?? el.textContent),
            ]);
            return x === y && (x === "links" || x === "rechts") ? x : `${x} | ${y}`;
          },
          { timeout: SEEN_MS },
        )
        .toMatch(/^(links|rechts)$/);
    } finally {
      await removeSheet(OWNER, apiPath);
      await Promise.all([owner.close(), teammate.close()]);
    }
  });
});

test.describe("Sheets: a co-editor's name tag stays readable", () => {
  test("the tag clears the column heads, the frozen rows and the scroll position", async ({
    browser,
  }) => {
    const apiPath = `${TEAM_ROOT}/e2e-sheets-peer-label-${Date.now()}.ycsv`;
    const rows = Array.from({ length: 60 }, (_, i) => [`rij${i + 1}`, String(i + 1)]);
    const plain = ycsv("blad", COLUMNS, rows);
    const frozen = (columns: number) =>
      plain.replace(
        "    header: true\n",
        `    header: true\n    freeze:\n      rows: 2\n      columns: ${columns}\n`,
      );
    const paths = [apiPath];
    await putSheet(OWNER, apiPath, plain);
    const owner = await openUser(browser, OWNER);
    const teammate = await openUser(browser, TEAMMATE);
    try {
      let a = await owner.newPage();
      let b = await teammate.newPage();
      await openSheet(a, apiPath);
      await openSheet(b, apiPath);

      const box = async (page: Page, cell: string) => {
        const [row, col] = cell.split("-");
        const cursor = page.locator(`[data-testid="peer-cursor"][data-cell="${row}-${col}"]`);
        await expect(cursor).toBeVisible({ timeout: SEEN_MS });
        const label = cursor.locator(".sx-o-peer-label");
        await expect(label).not.toHaveText("");
        const [c, l] = [await cursor.boundingBox(), await label.boundingBox()];
        const head = await page.getByTestId("colhead-0").boundingBox();
        if (!c || !l || !head) throw new Error("missing box");
        return { c, l, head };
      };
      const below = (m: Awaited<ReturnType<typeof box>>) => {
        expect(m.l.y).toBeGreaterThanOrEqual(m.c.y + m.c.height - 1);
        expect(m.l.y).toBeGreaterThanOrEqual(m.head.y + m.head.height - 1);
      };

      // Row 1 sits against the column heads: the tag hangs below the cell.
      await goTo(a, "naam1");
      below(await box(b, "0-0"));

      // A cell several rows down: the tag sits above it, under the heads.
      await goTo(a, "naam5");
      const mid = await box(b, "4-0");
      expect(mid.l.y + mid.l.height).toBeLessThanOrEqual(mid.c.y + 1);
      expect(mid.l.y).toBeGreaterThanOrEqual(mid.head.y + mid.head.height - 1);

      // Scrolled until that cell sits against the heads, stopping between scroll steps.
      const before = await box(b, "4-0");
      const delta = before.c.y - (before.head.y + before.head.height) - 5;
      await b.locator(".sx-scroller").evaluate((el, d) => {
        el.scrollTop += d;
      }, delta);
      await expect
        .poll(async () => {
          const m = await box(b, "4-0");
          return m.l.y >= m.c.y + m.c.height - 1 && m.l.y >= m.head.y + m.head.height - 1;
        })
        .toBe(true);

      // One frozen row: the first cell under it gets the tag below, clear of the frozen strip.
      for (const columns of [0, 1]) {
        // Everyone leaves first: a file written under an open session would lose to it.
        await Promise.all([a.close(), b.close()]);
        // A new file: the server keeps the open document of the first one.
        const frozenPath = apiPath.replace(".ycsv", `-freeze${columns}.ycsv`);
        paths.push(frozenPath);
        await putSheet(OWNER, frozenPath, frozen(columns));
        a = await owner.newPage();
        b = await teammate.newPage();
        await openSheet(a, frozenPath);
        await openSheet(b, frozenPath);
        await goTo(a, "naam2");
        const under = await box(b, "1-0");
        below(under);
        // With a frozen column too: the corner cell's tag is not clipped.
        if (columns) {
          await goTo(a, "naam1");
          below(await box(b, "0-0"));
        }
      }
    } finally {
      await Promise.all(paths.map((path) => removeSheet(OWNER, path)));
      await Promise.all([owner.close(), teammate.close()]);
    }
  });
});
