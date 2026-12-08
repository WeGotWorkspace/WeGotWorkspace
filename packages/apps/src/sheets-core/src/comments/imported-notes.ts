import type * as Y from "yjs";
import { LOCAL, sheetParts } from "@/sheets-core/src/model/workbook";
import type { Workbook } from "@/sheets-core/src/model/view";
import {
  anchorAt,
  anchorComment,
  cellLabel,
  type CellAnchor,
} from "@/sheets-core/src/comments/cell-comments";

/** A `notes` entry of the file (YCSV §3.8) that sits on a cell and still waits to become a comment. */
export type PendingNote = {
  sheetId: string;
  /** The address as the file wrote it; the entry's key in `notes`. */
  key: string;
  text: string;
  anchor: CellAnchor;
  /** The cell's name for the comment (`prijs3`, `kosten!prijs3`). */
  label: string;
};

/** The first message of the converted thread: the file holds no author, so the text says where it came from. */
export const IMPORTED_NOTE_PREFIX = "Imported note:";
export const importedNoteBody = (text: string): string => `${IMPORTED_NOTE_PREFIX}\n${text}`;

/**
 * The row and column an address names (§3.6): a column ref (quoted when it needs it) and a data
 * row number, `$` ignored. Ranges, bare column refs, the header row and unknown refs give null.
 */
export function resolveNoteAddress(
  key: string,
  colRefs: readonly string[],
  rowCount: number,
): { r: number; c: number } | null {
  const match = /^(.+?)(\d+)$/.exec(key.replaceAll("$", ""));
  if (!match) return null;
  let ref = match[1] as string;
  if (ref.length >= 2 && ref.startsWith("'") && ref.endsWith("'"))
    ref = ref.slice(1, -1).replaceAll("''", "'");
  const row = Number(match[2]);
  const c = colRefs.indexOf(ref);
  if (c < 0 || row < 1 || row > rowCount) return null;
  return { r: row - 1, c };
}

function notesOf(doc: Y.Doc, sheetId: string): Record<string, unknown> | null {
  const raw = sheetParts(doc, sheetId)?.meta.get("notes");
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

/** Every note still in the file that names a cell of its sheet and has text. */
export function pendingNotes(doc: Y.Doc, book: Workbook): PendingNote[] {
  const out: PendingNote[] = [];
  for (const sheetId of book.sheetIds()) {
    const notes = notesOf(doc, sheetId);
    const view = book.view(sheetId);
    if (!notes || !view) continue;
    for (const [key, value] of Object.entries(notes)) {
      const text = typeof value === "string" ? value.trim() : "";
      const at = resolveNoteAddress(key, view.colRefs, view.rowIds.length);
      if (!text || !at) continue;
      const anchor = anchorAt(book, sheetId, at.r, at.c);
      if (anchor)
        out.push({ sheetId, key, text, anchor, label: cellLabel(book, sheetId, at.r, at.c) });
    }
  }
  return out;
}

/**
 * The comment exists: pin it to the cell and take the note out of the file in one step, so
 * a second open finds nothing to convert. False when the note is already gone (someone else
 * converted it first).
 */
export function finishNote(doc: Y.Doc, note: PendingNote, threadId: string): boolean {
  const notes = notesOf(doc, note.sheetId);
  if (!notes || !(note.key in notes)) return false;
  const rest = { ...notes };
  delete rest[note.key];
  doc.transact(() => {
    const meta = sheetParts(doc, note.sheetId)?.meta;
    if (!meta) return;
    if (Object.keys(rest).length) meta.set("notes", rest);
    else meta.delete("notes");
    anchorComment(doc, threadId, note.anchor);
  }, LOCAL);
  return true;
}
