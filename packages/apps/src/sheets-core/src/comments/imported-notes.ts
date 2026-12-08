import type * as Y from "yjs";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import { LOCAL, sheetParts } from "@/sheets-core/src/model/workbook";
import type { Workbook } from "@/sheets-core/src/model/view";
import {
  anchorAt,
  anchorComment,
  cellLabel,
  placeAnchor,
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

/** Shown as the author of an imported note: no person wrote it in this file. */
export const IMPORTED_NOTE_AUTHOR = { id: "", name: "Imported note" };

/** True when the thread's first message is an imported note (stored body starts with the prefix). */
export const isImportedThread = (thread: DocsCommentThread): boolean =>
  Boolean(thread.messages[0]?.body.startsWith(`${IMPORTED_NOTE_PREFIX}\n`));

/** The thread as shown: an imported note has the "Imported note" author and no prefix in its text. */
export function showImportedThread(thread: DocsCommentThread): DocsCommentThread {
  const [first, ...rest] = thread.messages;
  if (!first || !isImportedThread(thread)) return thread;
  return {
    ...thread,
    createdBy: IMPORTED_NOTE_AUTHOR,
    messages: [
      {
        ...first,
        author: IMPORTED_NOTE_AUTHOR,
        body: first.body.slice(IMPORTED_NOTE_PREFIX.length + 1),
      },
      ...rest,
    ],
  };
}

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

/**
 * An imported note is one thread per cell. A thread without a cell (another tab converted the
 * note first) or a later one on the same cell is a duplicate and stays out; other threads stay.
 */
export function withoutDuplicateNotes(
  threads: DocsCommentThread[],
  anchors: Map<string, CellAnchor>,
  book: Workbook,
): DocsCommentThread[] {
  const earliest = new Map<string, DocsCommentThread>();
  for (const thread of threads) {
    const anchor = anchors.get(thread.id);
    const cell = anchor && isImportedThread(thread) ? placeAnchor(book, anchor) : null;
    if (!cell) continue;
    const key = `${cell.sheetId}:${cell.r}:${cell.c}`;
    const first = earliest.get(key);
    if (!first || thread.createdAt < first.createdAt) earliest.set(key, thread);
  }
  const keep = new Set([...earliest.values()].map((thread) => thread.id));
  return threads.filter((thread) => !isImportedThread(thread) || keep.has(thread.id));
}
