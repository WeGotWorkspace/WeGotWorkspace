import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readCellMeta } from "../model/cell-meta-ops";
import { textToDoc } from "../model/file";
import { SheetView } from "../model/view";
import { sheetIds } from "../model/workbook";
import type { YcsvClip } from "./clipboard";
import { mergeCells } from "../model/merges";
import { pasteCellMeta } from "./paste-meta";

const TEXT = `---
ycsv_version: 1
columns:
  - ref: a
  - ref: b
cells:
  b1:
    type: percent
  b2:
    source_formula: =GOOGLETRANSLATE(A2)
---
a,b
x,1
y,2
z,3
`;

function open() {
  const doc = new Y.Doc();
  textToDoc(TEXT, doc);
  const id = sheetIds(doc)[0]!;
  const view = new SheetView(doc, id);
  const snap = { rowIds: view.rowIds, colIds: view.colIds };
  return { sheet: { doc, id }, snap, rows: view.rowIds, b: view.colIds[1]! };
}

const clip = (meta?: YcsvClip["meta"]): YcsvClip => ({
  v: 1,
  cells: [["v"]],
  ...(meta ? { meta } : {}),
  values: [["v"]],
  origin: { r: 0, c: 0 },
  doc: "d",
});

describe("pasteCellMeta", () => {
  it("a copy with no overrides clears the destination's", () => {
    const { sheet, snap, rows, b } = open();
    pasteCellMeta(sheet, clip(), snap, { r: 0, c: 1 }, { h: 2, w: 1 }, null);
    const meta = readCellMeta(sheet);
    expect(meta[`${rows[0]}:${b}`]).toBeUndefined();
    expect(meta[`${rows[1]}:${b}`]).toBeUndefined();
  });

  it("a block takes the copied overrides; destinations that copied none are cleared", () => {
    const { sheet, snap, rows, b } = open();
    pasteCellMeta(
      sheet,
      clip([[{ type: "currency" }], [null]]),
      snap,
      { r: 0, c: 1 },
      { h: 2, w: 1 },
      null,
    );
    const meta = readCellMeta(sheet);
    expect(meta[`${rows[0]}:${b}`]).toEqual({ type: "currency" });
    expect(meta[`${rows[1]}:${b}`]).toBeUndefined();
  });

  it("a covered cell of a merge takes no overrides, the top-left one does", () => {
    const { sheet, snap, rows } = open();
    const a = snap.colIds[0]!;
    const b = snap.colIds[1]!;
    mergeCells(sheet, { r1: 0, c1: 0, r2: 0, c2: 1 });
    pasteCellMeta(
      sheet,
      clip([[{ type: "currency" }]]),
      snap,
      { r: 0, c: 0 },
      { h: 1, w: 2 },
      null,
    );
    const meta = readCellMeta(sheet);
    expect(meta[`${rows[0]}:${a}`]).toEqual({ type: "currency" });
    expect(meta[`${rows[0]}:${b}`]).toBeUndefined();
  });
});
