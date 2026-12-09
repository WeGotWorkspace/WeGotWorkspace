import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createMockWorkbookDoc } from "../mock/mock-workbook";
import { docToText, textToDoc } from "./file";
import { readRowHeights, setCellStyles, setColumnWidth, setRowHeights } from "./ops";
import { applySourceText } from "./source-apply";
import { resolveOrder } from "./order";
import { LOCAL, partsOf, sheetIds, sheetsOf, undoScope } from "./workbook";

function firstSheet(doc: Y.Doc) {
  const id = sheetIds(doc)[0] as string;
  const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
  return {
    id,
    p,
    rows: () => resolveOrder(p.rowOrder.toArray(), p.rowData),
    cols: () => resolveOrder(p.colOrder.toArray(), p.colData),
  };
}

describe("applySourceText", () => {
  it("applies row_heights from the source by row id and clears them when removed", () => {
    const doc = new Y.Doc();
    textToDoc("---\nheader: true\nrow_heights:\n  2: 80\n---\na\nx\ny\nz\n", doc);
    const sheet = firstSheet(doc);
    const rows = sheet.rows();
    expect(readRowHeights(sheet.p.meta)).toEqual({ [rows[1] as string]: 80 });
    const text = docToText(doc);
    expect(applySourceText(doc, text.replace(/"?2"?: 80/, "3: 120"))).toEqual({ ok: true });
    expect(readRowHeights(sheet.p.meta)).toEqual({ [rows[2] as string]: 120 });
    expect(applySourceText(doc, text.replace(/row_heights:\n\s+"?2"?: 80\n/, ""))).toEqual({
      ok: true,
    });
    expect(readRowHeights(sheet.p.meta)).toEqual({});
    expect(docToText(doc)).not.toContain("row_heights");
  });

  it("a reset after a source edit is not resurrected from the file text", () => {
    const doc = new Y.Doc();
    textToDoc("---\nheader: true\nrow_heights:\n  2: 80\n---\na\nx\ny\nz\n", doc);
    const sheet = firstSheet(doc);
    applySourceText(doc, docToText(doc).replace("\ny\n", "\nyy\n"));
    setRowHeights({ doc, id: sheet.id }, [sheet.rows()[1] as string], undefined);
    expect(docToText(doc)).not.toContain("row_heights");
  });

  it("is a no-op for the doc's own text (no update is emitted)", () => {
    const doc = createMockWorkbookDoc(40);
    const text = docToText(doc);
    let updates = 0;
    doc.on("update", () => {
      updates += 1;
    });
    expect(applySourceText(doc, text)).toEqual({ ok: true });
    expect(updates).toBe(0);
    expect(docToText(doc)).toBe(text);
  });

  it("round-trips an edit and keeps sheet, row and column ids", () => {
    const doc = createMockWorkbookDoc(40);
    const before = firstSheet(doc);
    const rows = before.rows();
    const cols = before.cols();
    const text = docToText(doc);
    const edited = text.replace("Appels", "Peren");
    expect(edited).not.toBe(text);
    expect(applySourceText(doc, edited).ok).toBe(true);
    expect(docToText(doc)).toBe(edited);
    const after = firstSheet(doc);
    expect(after.id).toBe(before.id);
    expect(after.rows()).toEqual(rows);
    expect(after.cols()).toEqual(cols);
  });

  it("keeps editor-only state (cell styles, widths) across an edit", () => {
    const doc = createMockWorkbookDoc(10);
    const sheet = firstSheet(doc);
    const ref = { doc, id: sheet.id };
    const rowId = sheet.rows()[0] as string;
    const colId = sheet.cols()[0] as string;
    setCellStyles(ref, [{ rowId, colId }], { bold: true });
    setColumnWidth(ref, colId, 222);
    const styles = sheet.p.meta.get("_cellStyles");
    expect(applySourceText(doc, docToText(doc).replace("Appels", "Peren")).ok).toBe(true);
    expect(sheet.p.meta.get("_cellStyles")).toEqual(styles);
    expect(sheet.p.colData.get(colId)?.get("width")).toBe(222);
  });

  it("adds and removes rows and columns", () => {
    const doc = new Y.Doc();
    textToDoc("---\nheader: true\ncolumns:\n  - ref: a\n  - ref: b\n---\na,b\n1,2\n3,4\n", doc);
    const sheet = firstSheet(doc);
    const [colA] = sheet.cols();
    const [row1] = sheet.rows();
    const next =
      "---\nycsv_version: 1\nheader: true\ncolumns:\n  - ref: a\n  - ref: c\n---\na,c\n1,x\n";
    expect(applySourceText(doc, next).ok).toBe(true);
    expect(sheet.cols()).toHaveLength(2);
    expect(sheet.cols()[0]).toBe(colA);
    expect(sheet.rows()).toEqual([row1]);
    expect(sheet.p.rowData.size).toBe(1);
    expect(docToText(doc)).toBe(next);
  });

  it("keeps formulas pointing at the same cells", () => {
    const doc = new Y.Doc();
    textToDoc("---\nheader: true\ncolumns:\n  - ref: a\n  - ref: b\n---\na,b\n1,=a1*2\n", doc);
    const next =
      "---\nycsv_version: 1\nheader: true\ncolumns:\n  - ref: a\n  - ref: b\n---\na,b\n5,=a1*3\n";
    expect(applySourceText(doc, next).ok).toBe(true);
    expect(docToText(doc)).toBe(next);
  });

  it("leaves the doc alone and reports a line on a YAML error", () => {
    const doc = createMockWorkbookDoc(5);
    const text = docToText(doc);
    const result = applySourceText(doc, "---\nname: [oops\n---\na\n1\n");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem.line).toBeGreaterThan(1);
      expect(result.problem.message).not.toMatch(/at line/);
    }
    expect(docToText(doc)).toBe(text);
  });

  it("accepts a plain CSV body (§2) and keeps the file's YCSV mode", () => {
    const doc = createMockWorkbookDoc(5);
    expect(applySourceText(doc, "a,b\n1,2\n")).toEqual({ ok: true });
    expect(docToText(doc).startsWith("---\n")).toBe(true);
  });

  it("reports an unterminated frontmatter without a line", () => {
    const doc = createMockWorkbookDoc(5);
    const result = applySourceText(doc, "---\nname: x\na,b\n");
    expect(result).toEqual({
      ok: false,
      problem: { message: "missing frontmatter closing marker" },
    });
  });

  it("is one undo step", () => {
    const doc = createMockWorkbookDoc(10);
    const undo = new Y.UndoManager(undoScope(doc), { trackedOrigins: new Set([LOCAL]) });
    const text = docToText(doc);
    applySourceText(doc, text.replace("Appels", "Peren"));
    undo.undo();
    expect(docToText(doc)).toBe(text);
  });
});
