import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, sheetCells, textToDoc } from "./file";
import {
  compareCellValues,
  deleteColumns,
  moveRows,
  readSorted,
  renameColumn,
  sortRows,
  trailingSummaryRows,
} from "./ops";
import { SheetView } from "./view";
import { partsOf, sheetIds, sheetsOf } from "./workbook";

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

describe("sorted (§3.8)", () => {
  const metaOf = (doc: Y.Doc, id: string) => partsOf(sheetsOf(doc).get(id)!).meta;

  it("records the column and order in the file, and reads it back", () => {
    const { doc, sheet, colIds } = setup();
    sortRows(sheet, colIds[1]!, true, { keep: 1 });
    expect(readSorted(metaOf(doc, sheet.id))).toEqual({ by: "prijs", order: "desc" });
    const text = docToText(doc);
    expect(text).toMatch(/sorted:\s*\n\s+by: prijs\n\s+order: desc/);
    const again = new Y.Doc();
    textToDoc(text, again);
    expect(readSorted(metaOf(again, sheetIds(again)[0]!))).toEqual({ by: "prijs", order: "desc" });
  });

  it("records a sort even when the rows were in that order already", () => {
    const { doc, sheet, colIds } = setup();
    sortRows(sheet, colIds[0]!, false, { keep: 1 });
    metaOf(doc, sheet.id).delete("sorted");
    expect(sortRows(sheet, colIds[0]!, false, { keep: 1 })).toBe(true);
    expect(readSorted(metaOf(doc, sheet.id))?.by).toBe("product");
  });

  it("follows a rename, and goes with the column or a hand-made order", () => {
    const { doc, sheet, colIds } = setup();
    sortRows(sheet, colIds[1]!, false);
    renameColumn(sheet, colIds[1]!, "bedrag");
    expect(readSorted(metaOf(doc, sheet.id))?.by).toBe("bedrag");
    moveRows(sheet, 0, 1, 3);
    expect(readSorted(metaOf(doc, sheet.id))).toBeNull();
    sortRows(sheet, colIds[1]!, false);
    deleteColumns(sheet, [1]);
    expect(readSorted(metaOf(doc, sheet.id))).toBeNull();
  });
});

describe("summary rows", () => {
  const STUDIO = `---
ycsv_version: 1
columns:
  - ref: product
  - ref: totaal
---
product,totaal
Appels,2.7
Brood,5.98
Kaas,8.5
Totaal,=SUM(totaal1:totaal3)
`;

  it("stay at the bottom, so a total does not count itself", () => {
    const doc = new Y.Doc();
    textToDoc(STUDIO, doc);
    const id = sheetIds(doc)[0]!;
    const view = new SheetView(doc, id);
    expect(trailingSummaryRows({ doc, id })).toBe(1);
    sortRows({ doc, id }, view.colIds[0]!, true);
    const rows = sheetCells(doc, id);
    expect(rows.map((row) => row[0])).toEqual(["Kaas", "Brood", "Appels", "Totaal"]);
    expect(rows[3]?.[1]).toBe("=SUM(totaal1:totaal3)");
  });

  it("a sheet of only formula rows sorts them all", () => {
    const doc = new Y.Doc();
    textToDoc(
      `---
ycsv_version: 1
columns:
  - ref: a
---
a
=SUM(1)
=MAX(3)
`,
      doc,
    );
    expect(trailingSummaryRows({ doc, id: sheetIds(doc)[0]! })).toBe(0);
  });
});

describe("rewriteRangesForSort with a header corner", () => {
  it("keeps the header corner and moves the data corner to the id now at its position", async () => {
    const { rewriteRangesForSort } = await import("./sort-ranges");
    const old = new Map([
      ["r_a", 0],
      ["r_b", 1],
      ["r_c", 2],
    ]);
    expect(
      rewriteRangesForSort("=SUM(a@header:a@r_c)", "s1", "s1", old, ["r_b", "r_c", "r_a"]),
    ).toBe("=SUM(a@header:a@r_a)");
  });
});
