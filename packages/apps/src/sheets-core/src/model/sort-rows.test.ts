import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { sheetCells, textToDoc } from "./file";
import { compareCellValues, sortRows } from "./ops";
import { SheetView } from "./view";
import { sheetIds } from "./workbook";

const TEXT = `---
ycsv_version: 1
columns:
  - ref: product
  - ref: prijs
---
product,prijs
Totaal,=SUM(prijs2:prijs5)
Kaas,4.5
appels,10
Brood,2
item 10,
`;

function setup() {
  const doc = new Y.Doc();
  textToDoc(TEXT, doc);
  const id = sheetIds(doc)[0]!;
  const view = new SheetView(doc, id);
  const col = (i: number) => sheetCells(doc, id).map((row) => row[i]);
  return { doc, sheet: { doc, id }, colIds: view.colIds, col };
}

describe("compareCellValues", () => {
  it("puts numbers first, text as people read it, blanks last", () => {
    expect(["b", "A", "item 10", "item 2", "", "3"].sort(compareCellValues)).toEqual([
      "3",
      "A",
      "b",
      "item 2",
      "item 10",
      "",
    ]);
  });
});

describe("sortRows", () => {
  it("keeps leading rows and sorts the rest into the file's row order", () => {
    const { sheet, colIds, col } = setup();
    expect(sortRows(sheet, colIds[0]!, false, { keep: 1 })).toBe(true);
    expect(col(0)).toEqual(["Totaal", "appels", "Brood", "item 10", "Kaas"]);
  });

  it("sorts on the value it is given (a formula's result) and blanks stay last descending", () => {
    const { sheet, colIds, col } = setup();
    const values = new Map<string, unknown>();
    const view = new SheetView(sheet.doc, sheet.id);
    view.rowIds.forEach((rowId, r) => values.set(rowId, [16.5, 4.5, 10, 2, ""][r]));
    sortRows(sheet, colIds[1]!, true, { valueFor: (rowId) => values.get(rowId) });
    expect(col(0)).toEqual(["Totaal", "appels", "Kaas", "Brood", "item 10"]);
  });

  it("keeps a range over the sorted rows covering the same positions", () => {
    const { sheet, colIds, col } = setup();
    sortRows(sheet, colIds[0]!, true, { keep: 1 });
    expect(col(1)[0]).toBe("=SUM(prijs2:prijs5)");
  });

  it("reports when the rows were in that order already", () => {
    const { sheet, colIds } = setup();
    sortRows(sheet, colIds[0]!, false, { keep: 1 });
    expect(sortRows(sheet, colIds[0]!, false, { keep: 1 })).toBe(false);
  });
});
