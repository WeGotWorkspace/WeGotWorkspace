/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import type { SheetColumn } from "./model/view";
import { buildPrintHtml, defaultPrintOptions, fitScale, type PrintSheet } from "./sheets-print";

const col = (ref: string, extra: Partial<SheetColumn> = {}): SheetColumn => ({
  colId: `c-${ref}`,
  ref,
  name: ref.toUpperCase(),
  ...extra,
});

const sheet = (over: Partial<PrintSheet> = {}): PrintSheet => ({
  title: "Budget",
  columns: [col("a"), col("b", { type: "currency", currency: "EUR", locale: "en-US" })],
  rowIds: ["r1", "r2", "r3"],
  frozenRows: 0,
  value: (c, rowId) => (c.ref === "a" ? `x<${rowId}>` : 1234.5),
  cellStyles: {},
  ...over,
});

describe("buildPrintHtml", () => {
  it("prints names in a repeating header, escaped values and number formats", () => {
    const html = buildPrintHtml(sheet(), defaultPrintOptions);
    expect(html).toContain("<thead><tr><th>A</th><th>B</th></tr></thead>");
    expect(html).toContain("x&#60;r1&#62;");
    expect(html).toContain("€1,234.50");
  });

  it("moves frozen data rows into the repeating header", () => {
    const html = buildPrintHtml(sheet({ frozenRows: 1 }), defaultPrintOptions);
    const head = html.slice(html.indexOf("<thead>"), html.indexOf("</thead>"));
    expect(head).toContain("r1");
    expect(html.slice(html.indexOf("<tbody>"))).not.toContain("r1");
  });

  it("leaves out hidden columns and rows", () => {
    const html = buildPrintHtml(
      sheet({
        columns: [col("a"), col("b", { hidden: true })],
        hiddenRows: new Set(["r2"]),
      }),
      defaultPrintOptions,
    );
    expect(html).not.toContain("<th>B</th>");
    expect(html).not.toContain("r2");
  });

  it("prints hidden columns and rows when skipping is off", () => {
    const html = buildPrintHtml(
      sheet({ columns: [col("a"), col("b", { hidden: true })], hiddenRows: new Set(["r2"]) }),
      { ...defaultPrintOptions, skipHidden: false },
    );
    expect(html).toContain("<th>B</th>");
    expect(html).toContain("r2");
  });

  it("keeps the header working when a frozen row is hidden", () => {
    const html = buildPrintHtml(
      sheet({ frozenRows: 2, hiddenRows: new Set(["r1"]) }),
      defaultPrintOptions,
    );
    const head = html.slice(html.indexOf("<thead>"), html.indexOf("</thead>"));
    expect(head).not.toContain("r1");
    expect(head).toContain("r2");
    expect(html.slice(html.indexOf("<tbody>"))).toContain("r3");
  });

  it("leaves out the rows the filter hides, unless applying the filter is off", () => {
    const filtered = sheet({ filteredRows: new Set(["r2"]) });
    expect(buildPrintHtml(filtered, defaultPrintOptions)).not.toContain("r2");
    expect(buildPrintHtml(filtered, { ...defaultPrintOptions, applyFilter: false })).toContain(
      "r2",
    );
  });

  it("keeps hidden and filtered rows apart: each has its own switch", () => {
    const both = sheet({ hiddenRows: new Set(["r1"]), filteredRows: new Set(["r2"]) });
    const html = (o: Partial<typeof defaultPrintOptions>) =>
      buildPrintHtml(both, { ...defaultPrintOptions, ...o });
    expect(html({})).not.toMatch(/r1|r2/);
    expect(html({ skipHidden: false })).toContain("r1");
    expect(html({ skipHidden: false })).not.toContain("r2");
    expect(html({ applyFilter: false })).toContain("r2");
    expect(html({ applyFilter: false })).not.toContain("r1");
  });

  it("fits the width of the printed columns only", () => {
    const wide = Array.from({ length: 20 }, (_, i) => col(`c${i}`, i < 18 ? { hidden: true } : {}));
    const html = buildPrintHtml(sheet({ columns: wide }), defaultPrintOptions);
    expect(html).not.toContain("zoom");
    const all = buildPrintHtml(sheet({ columns: wide }), {
      ...defaultPrintOptions,
      skipHidden: false,
    });
    expect(all).toContain("zoom");
  });

  it("ignores a cell align that is not left, center or right", () => {
    const html = buildPrintHtml(
      sheet({
        columns: [col("a")],
        cellStyles: { "r1:c-a": { align: 'x"><b>pwn</b>' } as never },
      }),
      defaultPrintOptions,
    );
    expect(html).not.toContain("<b>pwn");
    expect(html).not.toContain("a-x");
  });

  it("prints fill, colour, bold and border from column and cell styles", () => {
    const html = buildPrintHtml(
      sheet({
        columns: [col("a", { style: { bold: true, fill: "#ffeeaa" } })],
        cellStyles: { "r1:c-a": { border: true, color: "#112233" } },
      }),
      defaultPrintOptions,
    );
    expect(html).toContain('class="b bd" style="background-color:#ffeeaa;color:#112233"');
  });

  it("sets the page size and orientation", () => {
    const html = buildPrintHtml(sheet(), {
      ...defaultPrintOptions,
      pageSize: "letter",
      orientation: "landscape",
    });
    expect(html).toContain("size: letter landscape");
  });
});

describe("merges, wrap, strike and checkboxes", () => {
  const three = [col("a"), col("b"), col("c")];
  it("prints a merge as one spanning cell, cut to the printed rows and columns", () => {
    const merged = { r1: 0, c1: 0, r2: 1, c2: 1 };
    const html = buildPrintHtml(sheet({ columns: three, merges: [merged] }), defaultPrintOptions);
    expect(html).toContain('rowspan="2" colspan="2"');
    // The other cells of the merge are not printed: row 1 has only column c left.
    expect(html.match(/<tr>/g)).toHaveLength(4);
    const hiddenTop = buildPrintHtml(
      sheet({ columns: three, merges: [merged], hiddenRows: new Set(["r1"]) }),
      defaultPrintOptions,
    );
    expect(hiddenTop).toContain('colspan="2"');
    expect(hiddenTop).not.toContain("rowspan");
    expect(hiddenTop).toContain("x&#60;r1&#62;"); // the value of the merge's own top-left cell
  });
  it("prints wrap, strikethrough and a yes/no column as a box", () => {
    const html = buildPrintHtml(
      sheet({
        columns: [
          col("a", { style: { wrap: true, strikethrough: true } }),
          col("b", { type: "boolean" }),
        ],
        value: (c) => (c.ref === "b" ? true : "long text"),
      }),
      defaultPrintOptions,
    );
    expect(html).toContain('class="s w"');
    expect(html).toContain("\u2611");
  });
});

describe("fitScale", () => {
  const wide = Array.from({ length: 20 }, (_, i) => col(`c${i}`));
  it("shrinks a wide sheet and never enlarges a narrow one", () => {
    expect(fitScale(wide, defaultPrintOptions)).toBeLessThan(1);
    expect(fitScale([col("a")], defaultPrintOptions)).toBe(1);
    expect(fitScale(wide, { ...defaultPrintOptions, fitToWidth: false })).toBe(1);
  });
});

describe("frameBuilder", () => {
  it("removes the frame it made when the build is cancelled meanwhile", async () => {
    const { frameBuilder } = await import("./sheets-print");
    let cancelled = false;
    const build = frameBuilder(() => "<table></table>")(() => cancelled);
    cancelled = true;
    expect(await build).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
  });
});
