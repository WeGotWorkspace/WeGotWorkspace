import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "@/sheets-core/src/model/file";
import { Workbook } from "@/sheets-core/src/model/view";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import { insertRows } from "@/sheets-core/src/model/ops";
import { placeAnchor, readCellAnchors } from "@/sheets-core/src/comments/cell-comments";
import {
  finishNote,
  importedNoteBody,
  pendingNotes,
  resolveNoteAddress,
} from "@/sheets-core/src/comments/imported-notes";

const TEXT =
  "---\nycsv_version: 1\nheader: true\ncolumns:\n  - ref: naam\n  - ref: bedrag\nnotes:\n  bedrag2: Check met Ann\n  naam9: Past nergens\n---\nnaam,bedrag\nAnn,5\nBob,7\n";

function open(text = TEXT) {
  const doc = new Y.Doc();
  textToDoc(text, doc, { origin: "seed" });
  return { doc, book: new Workbook(doc), sheetId: sheetIds(doc)[0] as string };
}

describe("notes in the file become comments", () => {
  it("reads an address as a data cell, quoted refs and $ included", () => {
    const refs = ["naam", "Prijs incl. BTW"];
    expect(resolveNoteAddress("naam2", refs, 3)).toEqual({ r: 1, c: 0 });
    expect(resolveNoteAddress("$naam$2", refs, 3)).toEqual({ r: 1, c: 0 });
    expect(resolveNoteAddress("'Prijs incl. BTW'3", refs, 3)).toEqual({ r: 2, c: 1 });
    expect(resolveNoteAddress("naam0", refs, 3)).toBeNull();
    expect(resolveNoteAddress("naam4", refs, 3)).toBeNull();
    expect(resolveNoteAddress("naam1:naam2", refs, 3)).toBeNull();
    expect(resolveNoteAddress("nergens1", refs, 3)).toBeNull();
  });

  it("lists the notes that name a cell, not the ones that do not", () => {
    const { doc, book } = open();
    const notes = pendingNotes(doc, book);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ key: "bedrag2", text: "Check met Ann", label: "bedrag2" });
  });

  it("the comment says it is an imported note", () => {
    expect(importedNoteBody("Hallo")).toBe("Imported note:\nHallo");
  });

  it("converting once leaves nothing to convert on the next open", () => {
    const { doc, book, sheetId } = open();
    const [note] = pendingNotes(doc, book);
    expect(finishNote(doc, note!, "t1")).toBe(true);
    // The same note again (a second tab) does nothing.
    expect(finishNote(doc, note!, "t2")).toBe(false);
    expect([...readCellAnchors(doc).keys()]).toEqual(["t1"]);
    expect(pendingNotes(doc, book)).toEqual([]);

    // The saved file no longer holds the converted note; reopening it converts nothing.
    const saved = docToText(doc);
    expect(saved).not.toContain("Check met Ann");
    const again = open(saved);
    expect(pendingNotes(again.doc, again.book)).toEqual([]);
    expect(readCellAnchors(again.doc).size).toBe(0);
    void sheetId;
  });

  it("an address that names no cell stays in the file", () => {
    const { doc, book } = open();
    finishNote(doc, pendingNotes(doc, book)[0]!, "t1");
    expect(docToText(doc)).toContain("naam9: Past nergens");
  });

  it("the comment follows its cell when a row is inserted above", () => {
    const { doc, book, sheetId } = open();
    finishNote(doc, pendingNotes(doc, book)[0]!, "t1");
    insertRows({ doc, id: sheetId }, 0, 1);
    expect(placeAnchor(book, readCellAnchors(doc).get("t1")!)).toMatchObject({ r: 2, c: 1 });
  });

  it("a file with notes round-trips untouched until someone converts them", () => {
    const { doc } = open();
    const saved = docToText(doc);
    expect(saved).toContain("Check met Ann");
    expect(saved).toContain("naam9: Past nergens");
    const again = open(saved);
    expect(docToText(again.doc)).toBe(saved);
  });

  it("notes in a single-sheet file stay with the sheet, as in a book", () => {
    const { doc, book } = open("---\nsheets:\n  - ref: a\n    notes:\n      A1: Hoi\n---\nA\nx\n");
    expect(pendingNotes(doc, book)).toHaveLength(1);
  });
});
