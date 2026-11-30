import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { textToDoc, docToText } from "@/sheets-core/src/model/file";
import { addSheet, deleteRows, insertRows } from "@/sheets-core/src/model/ops";
import { Workbook } from "@/sheets-core/src/model/view";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import {
  anchorAt,
  anchorComment,
  placeAnchor,
  readCellAnchors,
} from "@/sheets-core/src/comments/cell-comments";

function book() {
  const doc = new Y.Doc();
  textToDoc("naam,bedrag\nAnn,5\nBob,7\n", doc, { origin: "seed" });
  const sheetId = sheetIds(doc)[0] as string;
  return { doc, sheetId, book: new Workbook(doc) };
}

describe("comments on cells", () => {
  it("a comment stays on its cell when a row is inserted above", () => {
    const { doc, sheetId, book: wb } = book();
    const anchor = anchorAt(wb, sheetId, 1, 1)!;
    anchorComment(doc, "t1", anchor);
    expect(placeAnchor(wb, readCellAnchors(doc).get("t1")!)).toMatchObject({
      r: 1,
      c: 1,
      label: "bedrag2",
    });

    insertRows({ doc, id: sheetId }, 0, 1);
    expect(placeAnchor(wb, readCellAnchors(doc).get("t1")!)).toMatchObject({
      r: 2,
      c: 1,
      label: "bedrag3",
    });
  });

  it("a comment whose row is deleted has no place", () => {
    const { doc, sheetId, book: wb } = book();
    anchorComment(doc, "t1", anchorAt(wb, sheetId, 0, 0)!);
    deleteRows({ doc, id: sheetId }, [0]);
    expect(placeAnchor(wb, readCellAnchors(doc).get("t1")!)).toBeNull();
  });

  it("names the sheet once the book has more than one", () => {
    const { doc, sheetId, book: wb } = book();
    anchorComment(doc, "t1", anchorAt(wb, sheetId, 0, 0)!);
    addSheet(doc, { name: "Totals", ref: "totals" });
    expect(placeAnchor(wb, readCellAnchors(doc).get("t1")!)?.label).toMatch(/!naam1$/);
  });

  it("the anchors are not part of the file text", () => {
    const { doc, sheetId, book: wb } = book();
    const before = docToText(doc);
    anchorComment(doc, "t1", anchorAt(wb, sheetId, 0, 0)!);
    expect(docToText(doc)).toBe(before);
  });
});
