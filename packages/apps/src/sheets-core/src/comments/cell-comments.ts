import * as Y from "yjs";
import { LOCAL } from "@/sheets-core/src/model/workbook";
import type { Workbook } from "@/sheets-core/src/model/view";
import { quoteSheet } from "@/sheets-core/src/model/refs";

/**
 * Where a comment sits: a cell by its stable ids, so a row or column inserted above or left
 * moves the comment with its cell (as presence does). The thread itself (messages,
 * reactions, resolved) is a Docs file thread on the server; only this anchor lives in the
 * collab doc, next to the book, as a Doc keeps its comment marks in its text.
 */
export type CellAnchor = { sheetId: string; rowId: string; colId: string };

/** Top-level map in the spreadsheet's Y.Doc: thread id → anchor. Not part of the YCSV text. */
export const CELL_COMMENTS = "cellComments";

export function cellCommentsOf(doc: Y.Doc): Y.Map<CellAnchor> {
  return doc.getMap<CellAnchor>(CELL_COMMENTS);
}

function isAnchor(value: unknown): value is CellAnchor {
  if (!value || typeof value !== "object") return false;
  const { sheetId, rowId, colId } = value as Record<string, unknown>;
  return typeof sheetId === "string" && typeof rowId === "string" && typeof colId === "string";
}

export function readCellAnchors(doc: Y.Doc): Map<string, CellAnchor> {
  const anchors = new Map<string, CellAnchor>();
  cellCommentsOf(doc).forEach((value, threadId) => {
    if (isAnchor(value)) anchors.set(threadId, value);
  });
  return anchors;
}

/** Saved with the doc (origin `LOCAL`), outside the undo scope: Ctrl+Z never drops a comment. */
export function anchorComment(doc: Y.Doc, threadId: string, anchor: CellAnchor): void {
  doc.transact(() => cellCommentsOf(doc).set(threadId, { ...anchor }), LOCAL);
}

export type PlacedCell = { sheetId: string; r: number; c: number; label: string };

/**
 * The cell's current place and its name as the name box writes it (`prijs3`, and
 * `kosten!prijs3` in a book with more than one sheet). Null when the row, column or sheet
 * is gone.
 */
export function placeAnchor(book: Workbook, anchor: CellAnchor): PlacedCell | null {
  const view = book.view(anchor.sheetId);
  if (!view) return null;
  const r = view.rowIndex.get(anchor.rowId);
  const c = view.colIndex.get(anchor.colId);
  if (r === undefined || c === undefined) return null;
  return { sheetId: anchor.sheetId, r, c, label: cellLabel(book, anchor.sheetId, r, c) };
}

export function cellLabel(book: Workbook, sheetId: string, r: number, c: number): string {
  const view = book.view(sheetId);
  if (!view) return "";
  const cell = `${view.colRefs[c] ?? ""}${r + 1}`;
  return book.sheetIds().length > 1 ? `${quoteSheet(view.ref)}!${cell}` : cell;
}

/** The anchor of the cell at (r, c) of a sheet, or null outside the sheet. */
export function anchorAt(book: Workbook, sheetId: string, r: number, c: number): CellAnchor | null {
  const view = book.view(sheetId);
  const rowId = view?.rowIds[r];
  const colId = view?.colIds[c];
  return rowId && colId ? { sheetId, rowId, colId } : null;
}
