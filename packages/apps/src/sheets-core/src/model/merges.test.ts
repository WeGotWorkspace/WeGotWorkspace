import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readCellMeta } from "./cell-meta-ops";
import { docToText, sheetCells, textToDoc } from "./file";
import {
  byRowAnchors,
  expandToMerges,
  firstShownRow,
  mergeCells,
  mergeCellsByIds,
  mergeLoss,
  mergesNow,
  rangeIds,
  unmergeCells,
} from "./merges";
import { deleteColumns, deleteRows, insertRows, moveRows, sortRows, writeCells } from "./ops";
import { SheetView } from "./view";
import { sheetIds } from "./workbook";

const TEXT = `---
ycsv_version: 1
columns:
  - ref: product
  - ref: prijs
  - ref: aantal
merges:
  - product2:prijs3
---
product,prijs,aantal
Kaas,4.5,1
Brood,,
appels,10,3
peren,2,4
`;

function setup(text = TEXT) {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  const id = sheetIds(doc)[0]!;
  const sheet = { doc, id };
  return { doc, sheet, view: new SheetView(doc, id), cells: () => sheetCells(doc, id) };
}

describe("merges in the file", () => {
  it("reads the addresses by position and writes them back", () => {
    const { doc, view } = setup();
    expect(view.merges).toEqual([{ r1: 1, c1: 0, r2: 2, c2: 1 }]);
    expect(docToText(doc)).toContain("merges:\n  - product2:prijs3\n");
  });

  it("ignores what it cannot place: the column names row, overlaps, unknown columns", () => {
    const { view } = setup(
      TEXT.replace(
        "  - product2:prijs3\n",
        "  - product0:prijs1\n  - product2:prijs3\n  - prijs3:aantal4\n  - nope1:nope2\n  - product9:prijs9\n",
      ),
    );
    expect(view.merges).toEqual([{ r1: 1, c1: 0, r2: 2, c2: 1 }]);
  });

  it("keeps a merge over a column whose quoted name holds a $", () => {
    const text = `---
ycsv_version: 1
columns:
  - ref: "Price ($)"
  - ref: qty
merges:
  - "'Price ($)'1:'Price ($)'3"
---
Price,qty
1,1
2,2
3,3
`;
    const { doc, view } = setup(text);
    expect(view.merges).toEqual([{ r1: 0, c1: 0, r2: 2, c2: 0 }]);
    expect(docToText(doc)).toContain("Price ($)");
    const again = setup(docToText(doc));
    expect(again.view.merges).toEqual([{ r1: 0, c1: 0, r2: 2, c2: 0 }]);
  });

  it("writes no merges key when there are none", () => {
    const { doc, sheet } = setup();
    unmergeCells(sheet, [{ r1: 0, c1: 0, r2: 9, c2: 9 }]);
    expect(docToText(doc)).not.toContain("merges");
  });
});

describe("merge and unmerge", () => {
  it("keeps the top-left value and clears the others", () => {
    const { sheet, view, cells } = setup();
    const range = { r1: 0, c1: 0, r2: 0, c2: 2 };
    expect(mergeLoss(sheet, range)).toBe(2);
    expect(mergeCells(sheet, range)).toBe(true);
    expect(cells()[0]).toEqual(["Kaas", "", ""]);
    expect(view.merges).toContainEqual(range);
  });

  it("merges by id: follows a row inserted above, and does nothing when a corner is gone", () => {
    const { sheet, view, cells } = setup();
    const ids = rangeIds(sheet, { r1: 0, c1: 0, r2: 0, c2: 2 })!;
    insertRows(sheet, 0, 1);
    expect(mergeCellsByIds(sheet, ids)).toBe(true);
    expect(cells()[1]).toEqual(["Kaas", "", ""]);
    expect(cells()[0]).toEqual(["", "", ""]);
    expect(view.merges).toContainEqual({ r1: 1, c1: 0, r2: 1, c2: 2 });
    const gone = rangeIds(sheet, { r1: 4, c1: 0, r2: 4, c2: 1 })!;
    deleteRows(sheet, [4]);
    expect(mergeCellsByIds(sheet, gone)).toBe(false);
    expect(cells()[3]).toEqual(["appels", "10", "3"]);
  });

  it("absorbs a merge inside the range, and refuses one cell", () => {
    const { sheet, view } = setup();
    expect(mergeCells(sheet, { r1: 1, c1: 1, r2: 1, c2: 1 })).toBe(false);
    mergeCells(sheet, { r1: 0, c1: 0, r2: 3, c2: 2 });
    expect(view.merges).toEqual([{ r1: 0, c1: 0, r2: 3, c2: 2 }]);
  });

  it("unmerges and leaves the cells where they are", () => {
    const { sheet, view, cells } = setup();
    expect(unmergeCells(sheet, [{ r1: 2, c1: 1, r2: 2, c2: 1 }])).toBe(true);
    expect(view.merges).toEqual([]);
    expect(cells()[2]).toEqual(["appels", "10", "3"]);
  });

  it("grows a range to hold whole merges", () => {
    const merges = [{ r1: 1, c1: 0, r2: 2, c2: 1 }];
    expect(expandToMerges({ r1: 2, c1: 1, r2: 3, c2: 2 }, merges)).toEqual({
      r1: 1,
      c1: 0,
      r2: 3,
      c2: 2,
    });
  });
});

describe("writes", () => {
  it("drop a write into a covered cell, keep the top-left one", () => {
    const { sheet, view, doc, cells } = setup();
    writeCells(sheet, [
      { rowId: view.rowIds[2]!, colId: view.colIds[0]!, value: "x" },
      { rowId: view.rowIds[1]!, colId: view.colIds[0]!, value: "top" },
    ]);
    void doc;
    expect(cells()[1]![0]).toBe("top");
    expect(cells()[2]![0]).toBe("appels");
  });
});

describe("rows and columns", () => {
  it("grow when a row is inserted inside, stay put when inserted above", () => {
    const { sheet, view } = setup();
    insertRows(sheet, 2, 1);
    expect(view.merges).toEqual([{ r1: 1, c1: 0, r2: 3, c2: 1 }]);
    insertRows(sheet, 1, 1);
    expect(view.merges).toEqual([{ r1: 2, c1: 0, r2: 4, c2: 1 }]);
  });

  it("shrink when rows go, and vanish at one cell", () => {
    const { sheet, view } = setup();
    deleteColumns(sheet, [1]);
    expect(view.merges).toEqual([{ r1: 1, c1: 0, r2: 2, c2: 0 }]);
    deleteRows(sheet, [2]);
    expect(view.merges).toEqual([]);
  });

  it("split when a move changes the block a merge covers", () => {
    const { sheet, view } = setup();
    moveRows(sheet, 3, 1, 2);
    expect(mergesNow(sheet)).toEqual([]);
    expect(view.merges).toEqual([]);
  });

  it("stay when a move leaves the block alone", () => {
    const { sheet, view } = setup();
    moveRows(sheet, 0, 1, 4);
    expect(view.merges).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
  });
});

describe("sort", () => {
  it("leaves rows inside a merge in place and sorts the others around them", () => {
    const { sheet, view, cells } = setup();
    sortRows(sheet, view.colIds[0]!, false);
    // Rows 2 and 3 (Brood, appels) stay; Kaas and peren trade by name: Kaas < peren, so no change.
    expect(cells().map((r) => r[0])).toEqual(["Kaas", "Brood", "appels", "peren"]);
    sortRows(sheet, view.colIds[0]!, true);
    expect(cells().map((r) => r[0])).toEqual(["peren", "Brood", "appels", "Kaas"]);
  });
});

describe("merge and cell meta", () => {
  it("merging drops the covered cells' overrides and keeps the top-left's", () => {
    const doc = new Y.Doc();
    textToDoc(
      `---
ycsv_version: 1
columns:
  - ref: a
  - ref: b
cells:
  a1:
    type: percent
  b1:
    source_formula: =GOOGLETRANSLATE(A1)
---
a,b
1,2
`,
      doc,
    );
    const id = sheetIds(doc)[0]!;
    const view = new SheetView(doc, id);
    const sheet = { doc, id };
    mergeCells(sheet, { r1: 0, c1: 0, r2: 0, c2: 1 });
    const meta = readCellMeta(sheet);
    expect(meta[`${view.rowIds[0]}:${view.colIds[0]}`]).toEqual({ type: "percent" });
    expect(meta[`${view.rowIds[0]}:${view.colIds[1]}`]).toBeUndefined();
  });
});

describe("a merge with a hidden top row", () => {
  const m = { r1: 0, r2: 2, c1: 0, c2: 1 };
  it("is drawn from its first visible row", () => {
    expect(firstShownRow(m, (r) => r === 0)).toBe(1);
    expect(firstShownRow(m, () => false)).toBe(0);
    expect(firstShownRow(m, () => true)).toBe(-1);
  });
  it("reads its value through the top-left row id", () => {
    const hidden = (r: number) => r === 0;
    expect(byRowAnchors([m], 1, 0, 0, (i) => `id${i}`, hidden)).toBe("0:id0;");
    expect(byRowAnchors([m], 1, 0, 0, (i) => `id${i}`)).toBe("");
  });
});
