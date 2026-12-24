import * as Y from "yjs";
import { renameColumnRefs, retargetRowRefs } from "../grid/shift";
import { HEADER_ROW } from "../formula/eval";
import { columnLetters } from "./column-letters";
import { newRowId } from "./ids";
import { deleteAllOccurrences, keeperIndex, resolveOrder } from "./order";
import { LOCAL, partsOf, sheetsOf, type SheetParts } from "./workbook";
import { shrinkMergesAfterDelete, snapshotMerges } from "./merges";
import type { SheetRef } from "./ops";

/**
 * The sheet's `header` flag (YCSV §4.1): whether the first CSV row holds the column names.
 * The grid always draws a column names row; with `header: false` it shows the column refs
 * (letters) and the file has no such row. Switching moves that row between the names and
 * the data, so nothing typed is lost (#2491).
 */
export function headerIsOn(meta: Y.Map<unknown>): boolean {
  return meta.get("header") !== false;
}

function parts(sheet: SheetRef): SheetParts {
  const map = sheetsOf(sheet.doc).get(sheet.id);
  if (!map) throw new Error(`no sheet ${sheet.id}`);
  return partsOf(map);
}

/** What a column shows as its name when the file has a names row: its `name`, else its ref. */
function label(col: Y.Map<unknown> | undefined, position: number): string {
  const name = col?.get("name");
  if (typeof name === "string") return name;
  const ref = String(col?.get("ref") ?? "");
  // A default letter in its own place is no name someone gave (a new sheet's A–F).
  return ref === columnLetters(position + 1) ? "" : ref;
}

/** True when some column has a name of its own (not its default letter). */
export function hasColumnNames(sheet: SheetRef): boolean {
  const p = parts(sheet);
  return resolveOrder(p.colOrder.toArray(), p.colData).some(
    (colId, c) => label(p.colData.get(colId), c) !== "",
  );
}

/** Rename refs on this sheet at once, every formula in the workbook rewritten (as `renameColumn`). */
function renameColumns(sheet: SheetRef, p: SheetParts, renames: Map<string, string>): void {
  const moves: { from: string; temp: string; to: string; colId: string }[] = [];
  let k = 0;
  for (const [colId, to] of renames) {
    const from = String(p.colData.get(colId)?.get("ref") ?? "");
    if (from === to) continue;
    // Through a temporary ref: `B → omzet` and `omzet → B` in one go must not merge columns.
    moves.push({ from, temp: `__header_${k}_${sheet.id}`, to, colId });
    k += 1;
  }
  if (moves.length === 0) return;
  for (const move of moves) p.colData.get(move.colId)?.set("ref", move.to);
  const sorted = p.meta.get("sorted") as { by?: string } | undefined;
  const sortedMove = moves.find((move) => move.from && move.from === sorted?.by);
  if (sorted && sortedMove) p.meta.set("sorted", { ...sorted, by: sortedMove.to });
  sheetsOf(sheet.doc).forEach((map, sheetId) => {
    const home = sheetId === sheet.id;
    partsOf(map).rowData.forEach((cells) => {
      cells.forEach((value, key) => {
        if (value.charCodeAt(0) !== 61) return;
        let next = value;
        for (const move of moves)
          if (move.from)
            next = renameColumnRefs(next, {
              sheetId: sheet.id,
              from: move.from,
              to: move.temp,
              home,
            });
        for (const move of moves)
          if (move.from)
            next = renameColumnRefs(next, {
              sheetId: sheet.id,
              from: move.temp,
              to: move.to,
              home,
            });
        if (next !== value) cells.set(key, next);
      });
    });
  });
}

/** Row 1 holds a formula: its text is no name, and the row cannot leave the data. */
export function firstRowHasFormula(sheet: SheetRef): boolean {
  const p = parts(sheet);
  const first = resolveOrder(p.rowOrder.toArray(), p.rowData)[0];
  const cells = first ? p.rowData.get(first) : undefined;
  if (!cells) return false;
  for (const value of cells.values()) if (value.startsWith("=")) return true;
  return false;
}

/** Point every formula of the workbook that refs `rowId` on this sheet at `toRowId`. */
function retargetRows(
  sheet: SheetRef,
  rowId: string,
  toRowId: string,
  literal?: (col: string) => string | null,
): void {
  sheetsOf(sheet.doc).forEach((map, sheetId) => {
    partsOf(map).rowData.forEach((rowCells) => {
      rowCells.forEach((value, key) => {
        if (value.charCodeAt(0) !== 61) return;
        const next = retargetRowRefs(value, {
          sheetId: sheet.id,
          home: sheetId === sheet.id,
          rowId,
          toRowId,
          literal,
        });
        if (next !== value) rowCells.set(key, next);
      });
    });
  });
}

/** The first free `name`, `name 2`, `name 3`… (refs compare case-insensitively; decision 10). */
function freeRef(name: string, used: Set<string>): string {
  let ref = name;
  for (let n = 2; used.has(ref.toLowerCase()); n += 1) ref = `${name} ${n}`;
  used.add(ref.toLowerCase());
  return ref;
}

/**
 * "Use as column names": row 1's texts become the column names (and refs, §4.4) and row 1
 * leaves the data, in one undo step. Formulas keep pointing at the same cells: refs to other
 * rows follow the row ids, refs to row 1 become header refs (`prijs0`, row 0, §7.1) and read
 * the column's name. A cell that is empty leaves its column's name as it was, and a ref to it
 * still reads as empty. Row 1 with a formula is refused (`false`): it would be deleted.
 */
export function firstRowToNames(sheet: SheetRef): boolean {
  if (firstRowHasFormula(sheet)) return false;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    p.meta.set("header", true);
    const rows = resolveOrder(p.rowOrder.toArray(), p.rowData);
    const firstId = rows[0];
    if (!firstId) return;
    const cells = p.rowData.get(firstId);
    const cols = resolveOrder(p.colOrder.toArray(), p.colData);
    const texts = cols.map((colId) => {
      const raw = cells?.get(colId) ?? "";
      return (raw.startsWith("'") ? raw.slice(1) : raw).trim();
    });
    const keep = new Set(
      cols.flatMap((colId, c) =>
        texts[c] ? [] : [String(p.colData.get(colId)?.get("ref") ?? "").toLowerCase()],
      ),
    );
    const renames = new Map<string, string>();
    cols.forEach((colId, c) => {
      const text = texts[c];
      if (text) renames.set(colId, freeRef(text, keep));
    });
    // Before the renames: a column is told apart by the ref a formula still uses.
    const unnamed = new Set(
      cols.flatMap((colId, c) =>
        texts[c] ? [] : [String(p.colData.get(colId)?.get("ref") ?? "")],
      ),
    );
    retargetRows(sheet, firstId, HEADER_ROW, (col) => (unnamed.has(col) ? '""' : null));
    renameColumns(sheet, p, renames);
    for (const colId of renames.keys()) p.colData.get(colId)?.delete("name");
    // Like deleteRows: a merge that started in this row shrinks to the rows it still has.
    const merges = snapshotMerges(sheet);
    deleteAllOccurrences(p.rowOrder, new Set([firstId]));
    p.rowData.delete(firstId);
    shrinkMergesAfterDelete(sheet, merges);
  }, LOCAL);
  return true;
}

/**
 * "Use as data row": the column names become data row 1 and the columns go back to their
 * letters (`A`, `B`…), in one undo step. Formulas keep their results: they name rows by id,
 * so `omzet3` becomes `C4`. A sheet whose columns only have their letters gets no new row.
 */
export function namesToFirstRow(sheet: SheetRef): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    p.meta.set("header", false);
    const cols = resolveOrder(p.colOrder.toArray(), p.colData);
    const labels = cols.map((colId, c) => label(p.colData.get(colId), c));
    if (labels.some((text) => text !== "")) {
      const row = new Y.Map<string>();
      cols.forEach((colId, c) => {
        const text = labels[c] ?? "";
        // §7.5: a name that starts with `=` or `'` is text, not a formula.
        if (text) row.set(colId, text.startsWith("=") || text.startsWith("'") ? `'${text}` : text);
      });
      const rowId = newRowId();
      const rows = resolveOrder(p.rowOrder.toArray(), p.rowData);
      p.rowData.set(rowId, row);
      p.rowOrder.insert(keeperIndex(p.rowOrder.toArray(), p.rowData, rows[0] ?? null), [rowId]);
      // Header refs (`prijs0`) point at the names, which are now this row.
      retargetRows(sheet, HEADER_ROW, rowId);
    }
    renameColumns(sheet, p, new Map(cols.map((colId, c) => [colId, columnLetters(c + 1)])));
    for (const colId of cols) p.colData.get(colId)?.delete("name");
  }, LOCAL);
}

/** What "First row is column names" shows: the file has a names row, and it holds names. */
export function columnNamesShown(sheet: SheetRef): boolean {
  return headerIsOn(parts(sheet).meta) && hasColumnNames(sheet);
}

/** The switch: row 1 into the names, or the names back into row 1. */
export function setColumnNamesRow(sheet: SheetRef, on: boolean): boolean {
  if (on) return firstRowToNames(sheet);
  namesToFirstRow(sheet);
  return true;
}

/** No cell holds anything (stops at the first one that does). */
export function sheetIsEmpty(sheet: SheetRef): boolean {
  for (const cells of parts(sheet).rowData.values()) if (cells.size > 0) return false;
  return true;
}
