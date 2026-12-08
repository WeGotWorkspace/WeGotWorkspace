import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { readHiddenRows, setColumnsHidden, setRowsHidden, setSheetHidden } from "./ops";
import { applySourceText } from "./source-apply";
import { resolveOrder } from "./order";
import { createSheetUndoManager } from "../collab/undo";
import { partsOf, sheetIds, sheetsOf } from "./workbook";

const sheetParts = (doc: Y.Doc, id: string) => partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
const resolveColIds = (p: ReturnType<typeof sheetParts>) =>
  resolveOrder(p.colOrder.toArray(), p.colData);

const FILE =
  "---\nycsv_version: 1\nsheets:\n  - ref: a\n    header: true\n    hidden_rows: [2, 3]\n    columns:\n      - ref: x\n        hidden: true\n      - ref: y\n  - ref: b\n    hidden: true\n    header: true\n---\nx,y\n1,2\n3,4\n5,6\n---\nz\n9\n";

describe("hidden rows, columns and sheets (#2657)", () => {
  it("a file with hidden state keeps it through open and save", () => {
    const doc = new Y.Doc();
    textToDoc(FILE, doc);
    const text = docToText(doc);
    expect(text).toContain("hidden_rows:\n      - 2\n      - 3");
    expect(text).toContain("hidden: true");
    const again = new Y.Doc();
    textToDoc(text, again);
    expect(docToText(again)).toBe(text);
  });

  it("hidden state set in the grid is written to the file and can be cleared", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\nheader: true\n---\nx,y\n1,2\n3,4\n", doc);
    const id = sheetIds(doc)[0] as string;
    const sheet = { doc, id };
    const parts = sheetParts(doc, id);
    const colId = resolveColIds(parts)[0] as string;
    const rowId = parts.rowOrder.toArray()[1] as string;
    setColumnsHidden(sheet, [colId], true);
    setRowsHidden(sheet, [rowId], true);
    expect(readHiddenRows(sheet)).toEqual([rowId]);
    const text = docToText(doc);
    expect(text).toContain("hidden: true");
    expect(text).toMatch(/hidden_rows:\n\s+- 2/);
    setColumnsHidden(sheet, [colId], false);
    setRowsHidden(sheet, [rowId], false);
    const cleared = docToText(doc);
    expect(cleared).not.toContain("hidden");
    // The data is untouched.
    expect(cleared.split("---\n").at(-1)).toBe("x,y\n1,2\n3,4\n");
  });

  it("the last visible sheet cannot be hidden, a hidden one can be shown", () => {
    const doc = new Y.Doc();
    textToDoc(FILE, doc);
    const [a, b] = sheetIds(doc) as [string, string];
    expect(setSheetHidden(doc, a, true)).toBe(false);
    expect(setSheetHidden(doc, b, false)).toBe(true);
    expect(setSheetHidden(doc, a, true)).toBe(true);
    expect(docToText(doc)).toMatch(/ref: a[\s\S]*hidden: true/);
  });

  it("editing the Source view applies hidden rows and columns", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\nheader: true\n---\nx,y\n1,2\n3,4\n", doc);
    const result = applySourceText(
      doc,
      "---\nycsv_version: 1\nheader: true\nhidden_rows: [1]\ncolumns:\n  - ref: x\n    hidden: true\n---\nx,y\n1,2\n3,4\n",
    );
    expect(result.ok).toBe(true);
    const text = docToText(doc);
    expect(text).toMatch(/hidden_rows:\n\s+- 1/);
    expect(text).toContain("hidden: true");
  });

  it("hiding several columns and rows is one undo step", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\nheader: true\n---\nx,y,z\n1,2,3\n4,5,6\n7,8,9\n", doc);
    const id = sheetIds(doc)[0] as string;
    const sheet = { doc, id };
    const parts = sheetParts(doc, id);
    const cols = resolveColIds(parts);
    const rows = parts.rowOrder.toArray() as string[];
    const undo = createSheetUndoManager(doc);
    setColumnsHidden(sheet, [cols[0] as string, cols[2] as string], true);
    setRowsHidden(sheet, [rows[0] as string, rows[2] as string], true);
    expect(readHiddenRows(sheet)).toHaveLength(2);
    undo.undo();
    expect(readHiddenRows(sheet)).toEqual([]);
    expect(parts.colData.get(cols[0] as string)?.get("hidden")).toBe(true);
    undo.undo();
    expect(parts.colData.get(cols[0] as string)?.get("hidden")).toBeFalsy();
    expect(parts.colData.get(cols[2] as string)?.get("hidden")).toBeFalsy();
  });

  it("showing every hidden column and row again is one undo step", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\nheader: true\n---\nx,y,z\n1,2,3\n4,5,6\n7,8,9\n", doc);
    const id = sheetIds(doc)[0] as string;
    const sheet = { doc, id };
    const parts = sheetParts(doc, id);
    const cols = resolveColIds(parts) as string[];
    const rows = parts.rowOrder.toArray() as string[];
    setColumnsHidden(sheet, [cols[0] as string, cols[1] as string], true);
    setRowsHidden(sheet, [rows[0] as string, rows[1] as string], true);
    const undo = createSheetUndoManager(doc);
    // "Show all" on a run: one call each for columns and rows.
    setColumnsHidden(sheet, [cols[0] as string, cols[1] as string], false);
    expect(cols.every((c) => !parts.colData.get(c)?.get("hidden"))).toBe(true);
    undo.undo();
    expect(parts.colData.get(cols[0] as string)?.get("hidden")).toBe(true);
    expect(parts.colData.get(cols[1] as string)?.get("hidden")).toBe(true);
    setRowsHidden(sheet, [rows[0] as string, rows[1] as string], false);
    expect(readHiddenRows(sheet)).toEqual([]);
    undo.undo();
    expect(readHiddenRows(sheet)).toHaveLength(2);
  });
});
