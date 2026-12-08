import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "@/sheets-core/src/model/file";
import { Workbook } from "@/sheets-core/src/model/view";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import { insertRows } from "@/sheets-core/src/model/ops";
import { placeAnchor, readCellAnchors } from "@/sheets-core/src/comments/cell-comments";
import {
  finishNote,
  importedNoteBody,
  pendingNotes,
  resolveNoteAddress,
  showImportedThread,
  withoutDuplicateNotes,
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
    const { doc, book } = open();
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

  const thread = (id: string, body: string, createdAt: string): DocsCommentThread => {
    const me = { id: "u1", name: "Ann" };
    return {
      id,
      anchorText: "bedrag2",
      createdAt,
      createdBy: me,
      resolved: false,
      messages: [{ id: `${id}m`, body, createdAt, author: me }],
    };
  };

  it("shows an imported note by 'Imported note', without the prefix; the stored body stays", () => {
    const stored = thread("t1", importedNoteBody("Check met Ann"), "2026-01-01T00:00:00Z");
    const shown = showImportedThread(stored);
    expect(shown.createdBy.name).toBe("Imported note");
    expect(shown.messages[0]).toMatchObject({
      body: "Check met Ann",
      author: { id: "", name: "Imported note" },
    });
    expect(stored.messages[0]!.body).toBe("Imported note:\nCheck met Ann");
    const plain = thread("t2", "Imported note: hi", "2026-01-01T00:00:00Z");
    expect(showImportedThread(plain)).toBe(plain);
  });

  it("two tabs converting the same note leave one comment", () => {
    const a = open();
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
    const bookB = new Workbook(b);
    const [noteA] = pendingNotes(a.doc, a.book);
    const [noteB] = pendingNotes(b, bookB);
    // Both pin before they see each other's update.
    expect(finishNote(a.doc, noteA!, "tA")).toBe(true);
    expect(finishNote(b, noteB!, "tB")).toBe(true);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
    expect(docToText(a.doc)).toBe(docToText(b));

    const body = importedNoteBody("Check met Ann");
    const threads = [
      thread("tB", body, "2026-01-01T00:00:02Z"),
      thread("tA", body, "2026-01-01T00:00:01Z"),
      thread("tLoser", body, "2026-01-01T00:00:03Z"), // never pinned: its tab lost the race
      thread("tOwn", "A reply-less comment of a person", "2026-01-01T00:00:04Z"),
    ];
    for (const { doc, book } of [a, { doc: b, book: bookB }]) {
      const kept = withoutDuplicateNotes(threads, readCellAnchors(doc), book).map((t) => t.id);
      expect(kept).toEqual(["tA", "tOwn"]);
    }
  });
});
