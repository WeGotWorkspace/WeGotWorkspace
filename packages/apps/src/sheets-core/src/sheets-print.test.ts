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

describe("fitScale", () => {
  const wide = Array.from({ length: 20 }, (_, i) => col(`c${i}`));
  it("shrinks a wide sheet and never enlarges a narrow one", () => {
    expect(fitScale(wide, defaultPrintOptions)).toBeLessThan(1);
    expect(fitScale([col("a")], defaultPrintOptions)).toBe(1);
    expect(fitScale(wide, { ...defaultPrintOptions, fitToWidth: false })).toBe(1);
  });
});
