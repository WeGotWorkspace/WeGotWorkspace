import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { cellColumn, parseCellAddress } from "./cell-meta";
import { patchCellMeta, readCellMeta } from "./cell-meta-ops";
import { docToText, textToDoc } from "./file";
import { sortRows, writeCells } from "./ops";
import { applySourceText } from "./source-apply";
import { SheetView } from "./view";
import { sheetIds } from "./workbook";

const TEXT = `---
ycsv_version: 1
columns:
  - ref: item
  - ref: bedrag
    type: number
cells:
  bedrag2:
    type: currency
    currency: USD
    style:
      bold: true
  bedrag3:
    source_formula: =GOOGLETRANSLATE(A3)
---
item,bedrag
Huur,1250
Totaal,3
Kaas,1
`;

function open() {
  const doc = new Y.Doc();
  textToDoc(TEXT, doc);
  const id = sheetIds(doc)[0]!;
  const view = new SheetView(doc, id);
  return { doc, sheet: { doc, id }, view, bedrag: view.colIds[1]!, rows: view.rowIds };
}

describe("cell type and original formula overrides", () => {
  it("reads single-cell entries by id and writes them back as addresses", () => {
    const { sheet, bedrag, rows } = open();
    const meta = readCellMeta(sheet);
    expect(meta[`${rows[1]}:${bedrag}`]).toEqual({ type: "currency", currency: "USD" });
    expect(meta[`${rows[2]}:${bedrag}`]).toEqual({ source_formula: "=GOOGLETRANSLATE(A3)" });
    const text = docToText(sheet.doc);
    expect(text).toContain("type: currency");
    expect(text).toContain("source_formula: =GOOGLETRANSLATE(A3)");
    // What is not held stays as it was.
    expect(text).toContain("bold: true");
    // And it reads back the same.
    const again = new Y.Doc();
    textToDoc(text, again);
    expect(docToText(again)).toBe(text);
  });

  it("follows the cell when rows are sorted", () => {
    const { sheet, view, bedrag, rows } = open();
    sortRows(sheet, bedrag, false);
    const meta = readCellMeta(sheet);
    expect(meta[`${rows[2]}:${bedrag}`]?.source_formula).toBe("=GOOGLETRANSLATE(A3)");
    const text = docToText(sheet.doc);
    // Sorted ascending: Kaas(1), Totaal(3), Huur(1250): the marker moved up with Kaas.
    expect(view.colIds).toHaveLength(2);
    expect(text).toMatch(/bedrag1:\s+source_formula/);
    expect(text).toMatch(/bedrag2:[\s\S]*type: currency/);
  });

  it("drops the original formula when the cell gets a value of its own", () => {
    const { sheet, bedrag, rows } = open();
    writeCells(sheet, [{ rowId: rows[2]!, colId: bedrag, value: "7" }]);
    expect(readCellMeta(sheet)[`${rows[2]}:${bedrag}`]).toBeUndefined();
    expect(docToText(sheet.doc)).not.toContain("source_formula");
  });

  it("sets and clears a type for cells, one undo step each", () => {
    const { sheet, bedrag, rows } = open();
    patchCellMeta(
      sheet,
      [{ rowId: rows[0]!, colId: bedrag }],
      { type: "percent" },
      { replaceFormat: true },
    );
    expect(readCellMeta(sheet)[`${rows[0]}:${bedrag}`]).toEqual({ type: "percent" });
    patchCellMeta(sheet, [{ rowId: rows[0]!, colId: bedrag }], { type: undefined });
    expect(readCellMeta(sheet)[`${rows[0]}:${bedrag}`]).toBeUndefined();
  });

  it("a cell type replaces the column's format options, not just the type", () => {
    const column = { type: "currency", currency: "EUR", minimumFractionDigits: 2 };
    expect(cellColumn(column, { type: "date" })).toEqual({ type: "date" });
    expect(cellColumn(column, { minimumFractionDigits: 0 })).toMatchObject({
      type: "currency",
      minimumFractionDigits: 0,
    });
    expect(cellColumn(column, undefined)).toBe(column);
  });

  it("finds quoted, dollar-marked and lettered addresses; refuses unknown ones", () => {
    const sheet = {
      rowIds: ["r1", "r2"],
      cols: [
        { colId: "c1", ref: "kw1" },
        { colId: "c2", ref: "prijs" },
      ],
    };
    expect(parseCellAddress("'kw1'2", sheet)).toEqual({ rowId: "r2", colId: "c1" });
    expect(parseCellAddress("$prijs$1", sheet)).toEqual({ rowId: "r1", colId: "c2" });
    expect(parseCellAddress("Prijs2", sheet)).toEqual({ rowId: "r2", colId: "c2" });
    expect(parseCellAddress("prijs3", sheet)).toBeNull();
    expect(parseCellAddress("nope1", sheet)).toBeNull();
  });
});

describe("the Source view and cell overrides", () => {
  it("reads overrides back from edited text, so the file and the grid agree", () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const id = sheetIds(doc)[0]!;
    const sheet = { doc, id };
    const edited = docToText(doc).replace(/\n {4}source_formula: .*\n/, "\n    type: percent\n");
    expect(applySourceText(doc, edited)).toEqual({ ok: true });
    const held = Object.values(readCellMeta(sheet));
    expect(held.some((m) => m.source_formula !== undefined)).toBe(false);
    expect(held).toContainEqual({ type: "percent" });
    expect(docToText(doc)).toBe(edited);
  });
});
