// #2653: the cells of a workbook as `FindSheet`s: what each cell shows, what it stores, and
// which rows and columns the person cannot see (hidden by hand or by their filter).
import type * as Y from "yjs";
import { literal } from "../engine/engine";
import type { ValueSource } from "../engine/host";
import { showValue } from "../grid/grid-shared";
import { readSnap } from "../grid/snapshot";
import { filteredRows, isFiltering } from "../filter/filter";
import { readSheetFilter } from "../filter/filter-store";
import { coveredCells } from "../model/merges";
import { readFreeze, readHiddenRows, trailingSummaryRows } from "../model/ops";
import type { Workbook } from "../model/view";
import type { FindSheet } from "./find";

/** A sheet of the book for the search; `filter` is this person's filter of that sheet. */
export function findSheetOf(
  book: Workbook,
  values: ValueSource,
  sheetId: string,
  filterKey: string | undefined,
  needFormulas: boolean,
): FindSheet | null {
  const view = book.view(sheetId);
  if (!view) return null;
  const doc: Y.Doc = book.doc;
  const snap = readSnap(book, sheetId);
  const columns = view.columns;
  const shownText = (r: number, c: number) => {
    const col = columns[c];
    const rowId = snap.rowIds[r];
    if (!col || !rowId) return "";
    const raw = view.rawById(rowId, col.colId);
    const value = raw.startsWith("=")
      ? (values.formulaValue(sheetId, col.ref, rowId) ?? "")
      : literal(raw);
    return value === "" || value === null ? "" : showValue(value, col);
  };
  const manual = new Set(readHiddenRows({ doc, id: sheetId }));
  // The person's filter (their own view, not in the file) hides rows like a hidden row does.
  const filter = readSheetFilter(filterKey ?? "", sheetId);
  const frozen = readFreeze(view.meta).rows;
  const tail = snap.rowIds.length - trailingSummaryRows({ doc, id: sheetId }, frozen);
  const filtered = isFiltering(filter)
    ? filteredRows(
        snap.rowIds.length,
        snap.colIds,
        filter,
        shownText,
        (r) => r < frozen || r >= tail,
      )
    : new Set<number>();
  const covered = view.merges.length ? coveredCells({ doc, id: sheetId }) : null;
  return {
    sheetId,
    rowIds: snap.rowIds,
    colIds: snap.colIds,
    // A formula is searched in the form the person typed it.
    stored: (r, c) => {
      const raw = snap.raw(r, c);
      return needFormulas && raw.startsWith("=") ? snap.toFile(raw) : raw;
    },
    shown: shownText,
    isHidden: (r, c) =>
      manual.has(snap.rowIds[r] ?? "") || filtered.has(r) || columns[c]?.hidden === true,
    isCovered: (r, c) => covered?.has(`${snap.rowIds[r]}:${snap.colIds[c]}`) === true,
  };
}
