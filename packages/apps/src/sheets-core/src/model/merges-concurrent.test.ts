import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToXlsx } from "../interop/export";
import { docToText, textToDoc } from "./file";
import { firstRowToNames } from "./header-row";
import {
  insertRowOutsideMerges,
  MERGE_PREFIX,
  MERGES,
  mergeCells,
  mergesNow,
  unmergeCells,
} from "./merges";
import { LOCAL, partsOf, sheetIds, sheetsOf } from "./workbook";
import { SheetView } from "./view";

const BASE = `---
ycsv_version: 1
header: false
columns:
  - ref: a
  - ref: b
  - ref: c
---
1,2,3
4,5,6
7,8,9
10,11,12
`;

function twoPeers() {
  const a = new Y.Doc();
  textToDoc(BASE, a);
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const id = sheetIds(a)[0] as string;
  const sync = () => {
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
  };
  return { a, b, id, sync, sa: { doc: a, id }, sb: { doc: b, id } };
}
const metaOf = (doc: Y.Doc, id: string) => partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>).meta;

describe("merges edited by two people at once", () => {
  it("keeps both when different ranges are merged concurrently", () => {
    const { a, b, id, sync, sa, sb } = twoPeers();
    mergeCells(sa, { r1: 0, c1: 0, r2: 0, c2: 1 });
    mergeCells(sb, { r1: 2, c1: 0, r2: 3, c2: 0 });
    sync();
    const want = [
      { r1: 0, c1: 0, r2: 0, c2: 1 },
      { r1: 2, c1: 0, r2: 3, c2: 0 },
    ];
    expect(mergesNow(sa)).toEqual(want);
    expect(mergesNow(sb)).toEqual(want);
    expect(new SheetView(a, id).merges).toEqual(want);
    expect(docToText(a)).toBe(docToText(b));
    expect(docToText(a)).toContain("merges:\n  - a1:b1\n  - a3:a4\n");
  });

  it("one person unmerging does not undo the other's merge", () => {
    const { id, sync, sa, sb } = twoPeers();
    mergeCells(sa, { r1: 0, c1: 0, r2: 0, c2: 1 });
    sync();
    mergeCells(sb, { r1: 2, c1: 0, r2: 3, c2: 0 });
    unmergeCells(sa, [{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
    sync();
    expect(mergesNow(sa)).toEqual([{ r1: 2, c1: 0, r2: 3, c2: 0 }]);
    expect(mergesNow(sb)).toEqual(mergesNow(sa));
    void id;
  });

  it("resolves overlapping merges to the same valid set on both sides, and the export works", async () => {
    const { a, b, sync, sa, sb } = twoPeers();
    mergeCells(sa, { r1: 0, c1: 0, r2: 1, c2: 1 });
    mergeCells(sb, { r1: 1, c1: 1, r2: 2, c2: 2 });
    sync();
    // The one that starts first (top, then left) wins; the other is left out.
    const valid = [{ r1: 0, c1: 0, r2: 1, c2: 1 }];
    expect(mergesNow(sa)).toEqual(valid);
    expect(mergesNow(sb)).toEqual(valid);
    expect(docToText(a)).toBe(docToText(b));
    expect(docToText(a)).toContain("merges:\n  - a1:b2\n");
    const out = await docToXlsx(a);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out.bytes as unknown as ArrayBuffer);
    expect(wb.worksheets[0]?.model.merges).toEqual(["A1:B2"]);
  });

  it("ExcelJS itself refuses an overlapping pair (why the export never gets one)", () => {
    const ws = new ExcelJS.Workbook().addWorksheet("x");
    ws.mergeCells(1, 1, 2, 2);
    expect(() => ws.mergeCells(2, 2, 3, 3)).toThrow();
  });

  it("reads the old single-array form, and the next write moves it to one key per merge", () => {
    const { a, id, sa } = twoPeers();
    const meta = metaOf(a, id);
    const rows = [...(sheetsOf(a).get(id) as Y.Map<unknown>).keys()];
    void rows;
    const view = new SheetView(a, id);
    const [r0, r1] = view.rowIds;
    const [c0, c1] = view.colIds;
    a.transact(() => meta.set(MERGES, [{ r1: r0, c1: c0, r2: r1, c2: c1 }]), LOCAL);
    expect(mergesNow(sa)).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
    mergeCells(sa, { r1: 3, c1: 0, r2: 3, c2: 2 });
    expect(meta.has(MERGES)).toBe(false);
    expect([...meta.keys()].filter((k) => k.startsWith(MERGE_PREFIX))).toHaveLength(2);
    expect(mergesNow(sa)).toHaveLength(2);
  });
});

describe("insert rows next to merges (paste with insert)", () => {
  it("moves the insertion point above a merge it would land inside", () => {
    const { sa } = twoPeers();
    mergeCells(sa, { r1: 1, c1: 0, r2: 2, c2: 1 });
    expect(insertRowOutsideMerges(sa, 2)).toBe(1);
    expect(insertRowOutsideMerges(sa, 1)).toBe(1);
    expect(insertRowOutsideMerges(sa, 3)).toBe(3);
    expect(insertRowOutsideMerges(sa, 0)).toBe(0);
  });

  it("follows a chain of merges in other columns", () => {
    const { sa } = twoPeers();
    mergeCells(sa, { r1: 1, c1: 0, r2: 2, c2: 0 });
    mergeCells(sa, { r1: 0, c1: 2, r2: 1, c2: 2 });
    expect(insertRowOutsideMerges(sa, 2)).toBe(0);
  });
});

describe("use as column names with a merge in row 1", () => {
  const withMerge = (rows: [number, number]) => {
    const doc = new Y.Doc();
    textToDoc(BASE.replace("header: false\n", ""), doc);
    const id = sheetIds(doc)[0] as string;
    const sheet = { doc, id };
    mergeCells(sheet, { r1: 0, c1: 0, r2: rows[1], c2: 0 });
    void rows;
    return {
      doc,
      id,
      sheet,
      undo: new Y.UndoManager(sheetsOf(doc), { trackedOrigins: new Set([LOCAL]) }),
    };
  };

  it("shrinks a merge over rows 1-3 to rows 2-3, anchored on the new first row", () => {
    const { sheet, undo } = withMerge([0, 2]);
    expect(mergesNow(sheet)).toEqual([{ r1: 0, c1: 0, r2: 2, c2: 0 }]);
    // The merge's top-left cell was row 1's; the names row takes it.
    firstRowToNames(sheet);
    expect(mergesNow(sheet)).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 0 }]);
    undo.undo();
    expect(mergesNow(sheet)).toEqual([{ r1: 0, c1: 0, r2: 2, c2: 0 }]);
  });

  it("drops a merge that was only in row 1 (nothing left to merge)", () => {
    const doc = new Y.Doc();
    textToDoc(BASE.replace("header: false\n", ""), doc);
    const id = sheetIds(doc)[0] as string;
    const sheet = { doc, id };
    mergeCells(sheet, { r1: 0, c1: 0, r2: 0, c2: 1 });
    const undo = new Y.UndoManager(sheetsOf(doc), { trackedOrigins: new Set([LOCAL]) });
    firstRowToNames(sheet);
    expect(mergesNow(sheet)).toEqual([]);
    undo.undo();
    expect(mergesNow(sheet)).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
  });
});
