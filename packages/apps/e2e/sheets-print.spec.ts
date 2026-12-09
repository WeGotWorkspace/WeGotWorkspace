// Print (#2659) in the real app: Share → Print builds the print document of the open sheet;
// the document is turned into a PDF the way the browser's Save as PDF would, and its text is
// checked: hidden rows and columns are left out, a merge is one cell, wrapped text and yes/no
// boxes print, and the frozen rows and the column names repeat on every page.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./helpers/live-test";
import { openSheet, openUser, OWNER, putSheet, removeSheet } from "./helpers/sheets-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

const ROWS = 90;
const note = (n: number) => `Long note ${n} ${"wrapping words ".repeat(2)}end${n}`;

const FILE = [
  "---",
  "sheets:",
  "  - ref: blad",
  "    header: true",
  "    freeze:",
  "      rows: 3",
  "    hidden_rows: [4]",
  "    merges:",
  "      - naam6:aantal7",
  "    columns:",
  "      - ref: naam",
  "      - ref: aantal",
  "      - ref: geheim",
  "        hidden: true",
  "      - ref: notitie",
  "        style:",
  "          wrap: true",
  "      - ref: klaar",
  "        type: boolean",
  "---",
  "naam,aantal,geheim,notitie,klaar",
  ...Array.from({ length: ROWS }, (_, i) => {
    const n = i + 1;
    if (n === 6) return `MERGED,,secret${n},${note(n)},true`;
    if (n === 7) return `,,secret${n},${note(n)},false`;
    return `item${n},${n},secret${n},${note(n)},${n % 2 === 0}`;
  }),
  "",
].join("\n");

test("print shows what the grid shows, over several pages", async ({ browser }) => {
  const apiPath = `/users/${OWNER}/e2e-print-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE);
  const context = await openUser(browser, OWNER);
  const page = await context.newPage();
  try {
    await openSheet(page, apiPath);
    await page.evaluate(() => {
      const w = window as unknown as { __printHtml?: string };
      new MutationObserver((records) => {
        for (const r of records)
          for (const n of r.addedNodes)
            if (n instanceof HTMLIFrameElement && n.contentWindow)
              n.contentWindow.print = () => {
                w.__printHtml = n.contentDocument!.documentElement.outerHTML;
              };
      }).observe(document.body, { childList: true });
    });
    await page.getByRole("button", { name: "Share" }).click();
    await page.getByRole("menuitem", { name: "Print" }).click();
    const dialog = page.getByTestId("sheets-print-dialog");
    await expect(
      dialog.getByRole("switch", { name: "Skip hidden columns and rows" }),
    ).toBeChecked();
    await expect(page.locator("iframe")).toHaveCount(1);
    await dialog.getByRole("button", { name: "Print" }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __printHtml?: string }).__printHtml))
      .toContain("<table>");
    const html = (await page.evaluate(
      () => (window as unknown as { __printHtml?: string }).__printHtml,
    ))!;

    // The same document as a PDF, as Save as PDF writes it.
    const pdfPage = await context.newPage();
    await pdfPage.setContent(html);
    const dir = mkdtempSync(path.join(tmpdir(), "wgw-print-"));
    if (process.env.PRINT_HTML_OUT) writeFileSync(process.env.PRINT_HTML_OUT, html);
    const pdf = path.join(dir, "sheet.pdf");
    writeFileSync(pdf, await pdfPage.pdf({ preferCSSPageSize: true, printBackground: true }));
    const text = execFileSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" });
    const pages = text.split("\f").filter((p) => p.trim());

    expect(pages.length).toBeGreaterThan(1);
    expect(text).not.toContain("geheim");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("item4 "); // hidden row 4
    expect(text).toContain("item5 ");
    expect(text.match(/MERGED/g)).toHaveLength(1);
    expect(text).toContain("☑");
    expect(text).toContain("end1");
    // Column names and the two frozen rows come back on every page.
    for (const p of pages) {
      expect(p).toContain("naam");
      expect(p).toContain("item1 ");
      expect(p).toContain("item2 ");
    }
  } finally {
    await context.close();
    await removeSheet(OWNER, apiPath);
  }
});
