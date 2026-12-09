import * as Y from "yjs";
import { dropColumnRefs, renameColumnRefs } from "../grid/shift";
import { dropSourceFormulas } from "./cell-meta-ops";
import { columnLetters } from "./column-letters";
import { RULE_FIELDS, styleWithRule, type RuleLook, type RulePreset } from "./cond-format";
import { readColumn } from "./view";
import { newColId, newRowId, newSheetId } from "./ids";
import { renameInRules, shrinkRulesForColumns, shrinkRulesForRows } from "./range-rules";
import { deleteAllOccurrences, keeperIndex, moveIn, resolveOrder } from "./order";
import {
  bookOf,
  HIDDEN_ROW_PREFIX,
  LOCAL,
  newSheetMap,
  partsOf,
  sheetHidden,
  sheetIds,
  sheetOrderOf,
  sheetsOf,
  type SheetParts,
} from "./workbook";

/**
 * Grid gestures on one sheet of the workbook (spike 6's `ops.ts`, ported to spike 9's
 * order-array layout). Every gesture is one transaction with origin "local": one undo step,
 * and the per-user UndoManager only undoes this person's own edits.
 *
 * Positions come from the grid (indexes into the resolved order); they are turned into ids
 * inside the transaction, so a gesture never writes by index into Yjs.
 */
export type SheetRef = { doc: Y.Doc; id: string };
export type CellWrite = { rowId: string; colId: string; value: string };

function parts(sheet: SheetRef): SheetParts {
  const map = sheetsOf(sheet.doc).get(sheet.id);
  if (!map) throw new Error(`no sheet ${sheet.id}`);
  return partsOf(map);
}

const rowsNow = (p: SheetParts) => resolveOrder(p.rowOrder.toArray(), p.rowData);
const colsNow = (p: SheetParts) => resolveOrder(p.colOrder.toArray(), p.colData);

/** Writes id-form raw values. Empty string clears (the key is removed: empty cells are omitted). */
export function writeCells(sheet: SheetRef, writes: CellWrite[]): void {
  if (writes.length === 0) return;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const changed: string[] = [];
    for (const w of writes) {
      const cells = p.rowData.get(w.rowId);
      if (!cells) continue;
      const before = cells.get(w.colId) ?? "";
      if (before === w.value) continue;
      if (w.value === "") cells.delete(w.colId);
      else cells.set(w.colId, w.value);
      changed.push(`${w.rowId}:${w.colId}`);
    }
    // A value of the person's own replaces the last value of an imported formula.
    dropSourceFormulas(p.meta, changed);
  }, LOCAL);
}

/** `ids`: callers that need known ids (tests, a replayed import) pass them; else random. */
export function insertRows(
  sheet: SheetRef,
  at: number,
  count: number,
  ids: string[] = Array.from({ length: count }, () => newRowId()),
): string[] {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const order = rowsNow(p);
    const before = order[Math.max(0, at)] ?? null;
    for (const id of ids) p.rowData.set(id, new Y.Map<string>());
    p.rowOrder.insert(keeperIndex(p.rowOrder.toArray(), p.rowData, before), ids);
  }, LOCAL);
  return ids;
}

export function deleteRows(sheet: SheetRef, indexes: number[]): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const order = rowsNow(p);
    const gone = new Set<string>();
    for (const i of indexes) {
      const id = order[i];
      if (id) gone.add(id);
    }
    shrinkRulesForRows(p.meta, order, gone);
    deleteAllOccurrences(p.rowOrder, gone);
    for (const id of gone) p.rowData.delete(id);
  }, LOCAL);
}

/**
 * Move rows [from, from+count) so they land in front of position `to` (positions before the
 * move, as spike 6's grid computes them). Only the order changes (spike 9): a peer's edit in
 * a moved row is kept.
 */
export function moveRows(sheet: SheetRef, from: number, count: number, to: number): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const order = rowsNow(p);
    const ids = order.slice(from, from + count);
    moveIn(p.rowOrder, p.rowData, ids, order[to] ?? null);
    // Rows put in place by hand: the sheet is no longer sorted by a column.
    p.meta.delete("sorted");
  }, LOCAL);
}

/** The first free default ref from `start` on (refs compare case-insensitively, §8.2). */
function uniqueRef(used: Set<string>, start: number): string {
  const lower = new Set([...used].map((ref) => ref.toLowerCase()));
  let k = start;
  while (lower.has(columnLetters(k).toLowerCase())) k += 1;
  return columnLetters(k);
}

export function insertColumns(
  sheet: SheetRef,
  at: number,
  count: number,
  given: { ids?: string[]; refs?: string[] } = {},
): string[] {
  const ids: string[] = [];
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const order = colsNow(p);
    const used = new Set<string>();
    p.colData.forEach((col) => used.add(String(col.get("ref"))));
    const taken = new Set(p.colData.keys());
    for (let k = 0; k < count; k += 1) {
      const colId = given.ids?.[k] ?? newColId(taken);
      taken.add(colId);
      ids.push(colId);
      const ref = given.refs?.[k] ?? uniqueRef(used, order.length + 1 + k);
      used.add(ref);
      const map = new Y.Map<unknown>();
      map.set("ref", ref);
      p.colData.set(colId, map);
    }
    // Rows get no cells for the new columns: a missing cell reads "".
    p.colOrder.insert(
      keeperIndex(p.colOrder.toArray(), p.colData, order[Math.max(0, at)] ?? null),
      ids,
    );
  }, LOCAL);
  return ids;
}

export function deleteColumns(sheet: SheetRef, indexes: number[]): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const order = colsNow(p);
    const gone: { colId: string; ref: string }[] = [];
    for (const i of new Set(indexes)) {
      const colId = order[i];
      if (colId) gone.push({ colId, ref: String(p.colData.get(colId)?.get("ref") ?? "") });
    }
    shrinkRulesForColumns(
      p.meta,
      order.map((id) => String(p.colData.get(id)?.get("ref") ?? "")),
      new Set(gone.map((g) => g.ref)),
    );
    deleteAllOccurrences(p.colOrder, new Set(gone.map((g) => g.colId)));
    for (const g of gone) p.colData.delete(g.colId);
    const sorted = readSorted(p.meta);
    if (sorted && gone.some((g) => g.ref === sorted.by)) p.meta.delete("sorted");
    p.rowData.forEach((cells) => {
      for (const g of gone) cells.delete(g.colId);
      cells.forEach((value, key) => {
        if (value.charCodeAt(0) !== 61) return;
        let next = value;
        for (const g of gone) next = dropColumnRefs(next, g.ref);
        if (next !== value) cells.set(key, next);
      });
    });
    // Style formulas of the columns left name columns too: a deleted one becomes #REF!.
    p.colData.forEach((col) => {
      const rest = col.get("rest");
      const style =
        rest && typeof rest === "object" ? (rest as Record<string, unknown>).style : null;
      if (!style || typeof style !== "object") return;
      const next: Record<string, unknown> = { ...(style as Record<string, unknown>) };
      let changed = false;
      for (const field of RULE_FIELDS) {
        const value = next[field];
        if (typeof value !== "string") continue;
        let out = `=${value}`;
        for (const g of gone) out = dropColumnRefs(out, g.ref);
        if (out.slice(1) !== value) {
          next[field] = out.slice(1);
          changed = true;
        }
      }
      if (changed) col.set("rest", { ...(rest as Record<string, unknown>), style: next });
    });
  }, LOCAL);
}

/** Move rows by id (a multi-row drag): they land contiguously, in this order, before `beforeId`. */
export function moveRowIds(sheet: SheetRef, ids: string[], beforeId: string | null): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    moveIn(p.rowOrder, p.rowData, ids, beforeId);
    p.meta.delete("sorted");
  }, LOCAL);
}

export function moveColumnIds(sheet: SheetRef, ids: string[], beforeId: string | null): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    moveIn(p.colOrder, p.colData, ids, beforeId);
  }, LOCAL);
}

/**
 * Set a column's ref. Formulas store `ref@rowId` (the id form names columns by ref), so every
 * formula in the workbook that points at this column is rewritten in the same transaction:
 * one undo step, and no formula breaks. The caller checks the ref first (`sheetRefProblem`).
 */
export function renameColumn(sheet: SheetRef, colId: string, ref: string): void {
  sheet.doc.transact(() => {
    const col = parts(sheet).colData.get(colId);
    if (!col) return;
    const from = String(col.get("ref") ?? "");
    if (from === ref) return;
    col.set("ref", ref);
    if (!from) return;
    const p = parts(sheet);
    const sorted = readSorted(p.meta);
    if (sorted?.by === from) p.meta.set("sorted", { ...sorted, by: ref });
    renameInRules(p.meta, from, ref);
    sheetsOf(sheet.doc).forEach((map, sheetId) => {
      const rename = { sheetId: sheet.id, from, to: ref, home: sheetId === sheet.id };
      renameInStyleFormulas(partsOf(map).colData, rename);
      partsOf(map).rowData.forEach((cells) => {
        cells.forEach((value, key) => {
          if (value.charCodeAt(0) !== 61) return;
          const next = renameColumnRefs(value, rename);
          if (next !== value) cells.set(key, next);
        });
      });
    });
  }, LOCAL);
}

/** Conditional style formulas (`fill: IF(@score < 0, …)`) name columns too: rewrite them with a rename. */
function renameInStyleFormulas(
  colData: Y.Map<Y.Map<unknown>>,
  rename: { sheetId: string; from: string; to: string; home: boolean },
): void {
  colData.forEach((col) => {
    const rest = col.get("rest");
    const style = rest && typeof rest === "object" ? (rest as Record<string, unknown>).style : null;
    if (!style || typeof style !== "object") return;
    const next: Record<string, unknown> = { ...(style as Record<string, unknown>) };
    let changed = false;
    for (const field of RULE_FIELDS) {
      const value = next[field];
      if (typeof value !== "string") continue;
      // The formula engine's rewrite works on `=formula` text.
      const out = renameColumnRefs(`=${value}`, rename).slice(1);
      if (out !== value) {
        next[field] = out;
        changed = true;
      }
    }
    if (changed) col.set("rest", { ...(rest as Record<string, unknown>), style: next });
  });
}

export function moveColumns(sheet: SheetRef, from: number, count: number, to: number): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const order = colsNow(p);
    moveIn(p.colOrder, p.colData, order.slice(from, from + count), order[to] ?? null);
  }, LOCAL);
}

export function setColumnWidth(sheet: SheetRef, colId: string, width: number): void {
  sheet.doc.transact(() => {
    parts(sheet).colData.get(colId)?.set("width", Math.round(width));
  }, LOCAL);
}

/** Hide or show columns (YCSV column `hidden`). The data and formulas are untouched. */
export function setColumnsHidden(sheet: SheetRef, colIds: string[], hidden: boolean): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    for (const colId of colIds) p.colData.get(colId)?.set("hidden", hidden);
  }, LOCAL);
}

/**
 * Hidden rows live in the sheet meta as one `hidden_row:<row id>` key per row (so they follow the row through
 * inserts, sorts and moves); the file holds data row numbers (`hidden_rows`, see file.ts).
 */
export function readHiddenRows(sheet: SheetRef): string[] {
  const ids: string[] = [];
  parts(sheet).meta.forEach((value, key) => {
    if (value === true && key.startsWith(HIDDEN_ROW_PREFIX))
      ids.push(key.slice(HIDDEN_ROW_PREFIX.length));
  });
  return ids;
}

export function setRowsHidden(sheet: SheetRef, rowIds: string[], hidden: boolean): void {
  if (rowIds.length === 0) return;
  sheet.doc.transact(() => {
    const meta = parts(sheet).meta;
    for (const id of rowIds) {
      if (hidden) meta.set(HIDDEN_ROW_PREFIX + id, true);
      else meta.delete(HIDDEN_ROW_PREFIX + id);
    }
  }, LOCAL);
}

/** Hide a sheet (YCSV sheet `hidden`). The last visible sheet stays: returns false then. */
export function setSheetHidden(doc: Y.Doc, sheetId: string, hidden: boolean): boolean {
  let done = false;
  doc.transact(() => {
    const map = sheetsOf(doc).get(sheetId);
    if (!map) return;
    const meta = partsOf(map).meta;
    if (hidden) {
      const others = sheetIds(doc).filter(
        (id) => id !== sheetId && sheetsOf(doc).get(id) && !sheetHidden(doc, id),
      );
      if (others.length === 0) return;
      meta.set("hidden", true);
    } else meta.delete("hidden");
    done = true;
  }, LOCAL);
  return done;
}

/**
 * Frozen rows and columns in app terms: `rows` counts data rows under the header (the
 * header always stays in view), `columns` counts columns from the left.
 */
export type Freeze = { rows: number; columns: number };

const freezeCount = (value: unknown) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Spec §3.8 stores `freeze: {rows, columns}` where the header row counts as a row, so
 * one frozen data row is `rows: 2`. The spike key `frozen_rows` (data rows) still reads.
 */
export function readFreeze(meta: Y.Map<unknown>): Freeze {
  const freeze = meta.get("freeze");
  if (freeze && typeof freeze === "object") {
    const f = freeze as Record<string, unknown>;
    return { rows: Math.max(0, freezeCount(f.rows) - 1), columns: freezeCount(f.columns) };
  }
  return { rows: freezeCount(meta.get("frozen_rows")), columns: 0 };
}

export function setFreeze(sheet: SheetRef, patch: Partial<Freeze>): void {
  sheet.doc.transact(() => {
    const meta = parts(sheet).meta;
    const next = { ...readFreeze(meta), ...patch };
    const out: Record<string, number> = {};
    if (next.rows > 0) out.rows = next.rows + 1;
    if (next.columns > 0) out.columns = next.columns;
    if (Object.keys(out).length) meta.set("freeze", out);
    else meta.delete("freeze");
    meta.delete("frozen_rows");
  }, LOCAL);
}

export function setFrozenRows(sheet: SheetRef, rows: number): void {
  setFreeze(sheet, { rows });
}

// ---------------------------------------------------------------- sort (spike 9)

/** Spec §3.8 `sorted`: the column (by ref) the data rows were last sorted by. */
export type SortedBy = { by: string; order: "asc" | "desc" };

export function readSorted(meta: Y.Map<unknown>): SortedBy | null {
  const value = meta.get("sorted");
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.by !== "string" || v.by === "") return null;
  return { by: v.by, order: v.order === "desc" ? "desc" : "asc" };
}

export function compareCellValues(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "") return 1;
  if (b === "") return -1;
  const na = Number(a);
  const nb = Number(b);
  const aNum = a.trim() !== "" && Number.isFinite(na);
  const bNum = b.trim() !== "" && Number.isFinite(nb);
  if (aNum && bNum) return na - nb;
  if (aNum) return -1;
  if (bNum) return 1;
  // Text as people read it: "item 2" before "item 10", case only breaks ties.
  const c = a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  return c !== 0 ? c : a < b ? -1 : 1;
}

const REF = String.raw`(?:'(?:[^']|'')*'|[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*)`;
const SHEET = String.raw`[A-Za-z0-9_]+`;
const ID = String.raw`[A-Za-z0-9_]+`;
const RANGE = new RegExp(
  `(?:(${SHEET})!)?(\\$?${REF})@(\\$?)(${ID}):(?:(${SHEET})!)?(\\$?${REF})@(\\$?)(${ID})`,
  "g",
);

/**
 * Sort moves values, not the frame (spike 9): a range whose endpoints were at positions
 * i..j covers i..j again. Integration slice: ranges that point into the sorted sheet from
 * another sheet (`s_x!a@r1:s_x!a@r9`) are rewritten too; ranges of the sorted sheet that
 * point elsewhere are left alone.
 */
export function rewriteRangesForSort(
  value: string,
  ownSheet: string,
  sortedSheet: string,
  oldIndex: ReadonlyMap<string, number>,
  newOrder: readonly string[],
): string {
  if (!value.startsWith("=") || !value.includes(":")) return value;
  return value.replace(
    RANGE,
    (
      whole,
      s1: string | undefined,
      r1: string,
      d1: string,
      a: string,
      s2: string | undefined,
      r2: string,
      d2: string,
      b: string,
    ) => {
      const sheetA = s1 ?? ownSheet;
      const sheetB = s2 ?? sheetA;
      if (sheetA !== sortedSheet || sheetB !== sortedSheet) return whole;
      const i = oldIndex.get(a);
      const j = oldIndex.get(b);
      if (i === undefined || j === undefined) return whole;
      const na = newOrder[i];
      const nb = newOrder[j];
      if (na === undefined || nb === undefined) return whole;
      return `${s1 ? `${s1}!` : ""}${r1}@${d1}${na}:${s2 ? `${s2}!` : ""}${r2}@${d2}${nb}`;
    },
  );
}

const SUMMARY_CALL =
  /\b(?:SUM|SUMIF|SUMIFS|AVERAGE|AVERAGEIF|COUNT|COUNTA|COUNTIF|MIN|MAX|MEDIAN|SUBTOTAL|PRODUCT)\s*\(/i;

/**
 * Rows at the bottom that sum up the rows above (a "Totaal" row): a formula with a range
 * or an aggregate (SUM, AVERAGE, COUNT, …). A sort leaves them at the bottom, as Excel's
 * table total row; sorted in, `=SUM(totaal1:totaal5)` would count itself.
 */
export function trailingSummaryRows(sheet: SheetRef, keep = 0): number {
  const p = parts(sheet);
  const rows = rowsNow(p);
  let n = 0;
  for (let i = rows.length - 1; i >= keep; i -= 1) {
    let summary = false;
    p.rowData.get(rows[i] ?? "")?.forEach((value) => {
      if (summary || value.charCodeAt(0) !== 61) return;
      RANGE.lastIndex = 0;
      if (RANGE.test(value) || SUMMARY_CALL.test(value)) summary = true;
    });
    if (!summary) break;
    n += 1;
  }
  // A sheet of nothing but formulas has no rows to sum up: sort them all.
  return n >= rows.length - keep - 1 ? 0 : n;
}

/**
 * Sort the rows of a sheet by one column (numbers first, blanks last, stable). The new
 * order is the file's row order: everyone sees it, and undo takes it back.
 *
 * `keep`: leading rows that stay put (frozen rows: a title or header row); summary rows
 * at the bottom stay put too ({@link trailingSummaryRows}). `valueFor`: the
 * value to sort on, so formulas sort by their result; by default the cell's raw text.
 * Records the sort as `sorted` (§3.8). Returns false when nothing changed (nothing to undo).
 */
export function sortRows(
  sheet: SheetRef,
  colId: string,
  descending = false,
  options: { keep?: number; valueFor?: (rowId: string) => unknown } = {},
): boolean {
  let changed = false;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const old = rowsNow(p);
    const keep = Math.max(0, Math.min(options.keep ?? 0, old.length));
    const tail = trailingSummaryRows(sheet, keep);
    const text = (rowId: string) => {
      const v = options.valueFor ? options.valueFor(rowId) : p.rowData.get(rowId)?.get(colId);
      return v === undefined || v === null ? "" : String(v);
    };
    const keyed = old
      .slice(keep, old.length - tail)
      .map((id, index) => ({ id, index, v: text(id) }));
    keyed.sort((x, y) => {
      let c = compareCellValues(x.v, y.v);
      if (descending && x.v !== "" && y.v !== "") c = -c;
      return c !== 0 ? c : x.index - y.index;
    });
    const order = [
      ...old.slice(0, keep),
      ...keyed.map((k) => k.id),
      ...old.slice(old.length - tail),
    ];
    // Record the sort (§3.8) so everyone sees which column the order comes from.
    const by = String(p.colData.get(colId)?.get("ref") ?? "");
    const was = readSorted(p.meta);
    const order_ = descending ? "desc" : "asc";
    if (by && (was?.by !== by || was.order !== order_)) {
      p.meta.set("sorted", { by, order: order_ });
      changed = true;
    }
    if (order.every((id, i) => id === old[i])) return;
    changed = true;
    const oldIndex = new Map<string, number>();
    old.forEach((id, i) => oldIndex.set(id, i));
    sheetsOf(sheet.doc).forEach((map, ownId) => {
      partsOf(map).rowData.forEach((cells) => {
        cells.forEach((value, key) => {
          if (value.charCodeAt(0) !== 61) return;
          const next = rewriteRangesForSort(value, ownId, sheet.id, oldIndex, order);
          if (next !== value) cells.set(key, next);
        });
      });
    });
    p.rowOrder.delete(0, p.rowOrder.length);
    p.rowOrder.insert(0, order);
  }, LOCAL);
  return changed;
}

// ---------------------------------------------------------------- sheets

function uniqueSheetRef(doc: Y.Doc, base: string): string {
  const used = new Set<string>();
  sheetsOf(doc).forEach((map) => used.add(String(map.get("ref"))));
  if (!used.has(base)) return base;
  let k = 2;
  while (used.has(`${base}${k}`)) k += 1;
  return `${base}${k}`;
}

/** A new sheet with `cols` empty columns and `rows` empty rows, after `afterId` (null = end). */
export function addSheet(
  doc: Y.Doc,
  options: {
    ref?: string;
    /** Display name (YCSV `name`); unset shows the ref. */
    name?: string;
    cols?: number;
    rows?: number;
    beforeId?: string | null;
  } = {},
): string {
  const id = newSheetId();
  doc.transact(() => {
    const ref = uniqueSheetRef(doc, options.ref ?? `sheet${sheetIds(doc).length + 1}`);
    const map = newSheetMap(ref);
    if (options.name) map.set("name", options.name);
    sheetsOf(doc).set(id, map);
    const p = partsOf(map);
    const taken = new Set<string>();
    const colIds: string[] = [];
    for (let c = 0; c < (options.cols ?? 4); c += 1) {
      const colId = newColId(taken);
      taken.add(colId);
      colIds.push(colId);
      const col = new Y.Map<unknown>();
      col.set("ref", columnLetters(c + 1));
      p.colData.set(colId, col);
    }
    p.colOrder.push(colIds);
    const rowIds = Array.from({ length: options.rows ?? 20 }, () => newRowId());
    for (const rowId of rowIds) p.rowData.set(rowId, new Y.Map<string>());
    p.rowOrder.push(rowIds);
    const order = sheetOrderOf(doc);
    order.insert(keeperIndex(order.toArray(), sheetsOf(doc), options.beforeId ?? null), [id]);
  }, LOCAL);
  return id;
}

/** Rename a sheet's ref (what formulas show). Formulas store the sheet id, so none break. */
export function renameSheet(doc: Y.Doc, sheetId: string, ref: string): void {
  doc.transact(() => sheetsOf(doc).get(sheetId)?.set("ref", ref), LOCAL);
}

export function moveSheet(doc: Y.Doc, sheetId: string, beforeId: string | null): void {
  doc.transact(() => moveIn(sheetOrderOf(doc), sheetsOf(doc), [sheetId], beforeId), LOCAL);
}

/** Delete a sheet. Cross-sheet refs to it read #REF (the formula text keeps the id). */
export function deleteSheet(doc: Y.Doc, sheetId: string): void {
  doc.transact(() => {
    if (sheetIds(doc).length <= 1) return;
    deleteAllOccurrences(sheetOrderOf(doc), new Set([sheetId]));
    sheetsOf(doc).delete(sheetId);
  }, LOCAL);
}

export function setBookDefs(doc: Y.Doc, defs: Record<string, unknown>): void {
  doc.transact(() => {
    if (Object.keys(defs).length) bookOf(doc).set("defs", defs);
    else bookOf(doc).delete("defs");
  }, LOCAL);
}

/** A sheet's own `defs` (an unknown field since YCSV §3.5): only to move them up or clear. */
export function setSheetDefs(sheet: SheetRef, defs: Record<string, unknown>): void {
  sheet.doc.transact(() => {
    const meta = parts(sheet).meta;
    if (Object.keys(defs).length) meta.set("defs", defs);
    else meta.delete("defs");
  }, LOCAL);
}

// ---------------------------------------------------------------- settings and formatting (app shell)

/** Column-def fields the settings panel and format bar write. `undefined` removes a key. */
export type ColumnPatch = {
  name?: string | undefined;
  type?: string | undefined;
  /** Merged into the column's `rest` (format options, style, validate). */
  rest?: Record<string, unknown>;
};

function patchColumnMap(col: Y.Map<unknown>, patch: ColumnPatch): void {
  if ("name" in patch) {
    if (patch.name) col.set("name", patch.name);
    else col.delete("name");
  }
  if ("type" in patch) {
    if (patch.type && patch.type !== "string") col.set("type", patch.type);
    else col.delete("type");
  }
  if (patch.rest) {
    const current = col.get("rest");
    const next: Record<string, unknown> = {
      ...(current && typeof current === "object" ? (current as Record<string, unknown>) : {}),
    };
    for (const [key, value] of Object.entries(patch.rest)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    if (Object.keys(next).length) col.set("rest", next);
    else col.delete("rest");
  }
}

/** A conditional formatting rule to add: the condition (a preset) and the look it gives. */
export type ConditionalRule = { preset: RulePreset; look: RuleLook };

/**
 * Add a rule to columns (YCSV §3.3.1 conditional style formulas, see cond-format.ts). The
 * new rule goes first; a formula that is already there stays as written under it.
 * One undo step.
 */
export function addConditionalRule(sheet: SheetRef, colIds: string[], rule: ConditionalRule): void {
  updateColumns(sheet, colIds, (colId) => {
    const col = readColumn(colId, parts(sheet).colData.get(colId));
    return { rest: { style: styleWithRule(col.rawStyle, col.ref, rule) } };
  });
}

/** One undo step for any number of columns (the format bar applies to every selected column). */
export function updateColumns(
  sheet: SheetRef,
  colIds: string[],
  patch: ColumnPatch | ((colId: string) => ColumnPatch),
): void {
  sheet.doc.transact(() => {
    const p = parts(sheet);
    for (const colId of colIds) {
      const col = p.colData.get(colId);
      if (col) patchColumnMap(col, typeof patch === "function" ? patch(colId) : patch);
    }
  }, LOCAL);
}

/** Editor-only cell style overrides, keyed `rowId:colId` (stay out of the file; see file.ts). */
export const CELL_STYLES = "_cellStyles";
export type CellStyleMap = Record<string, Record<string, unknown>>;

export function readCellStyles(sheet: SheetRef): CellStyleMap {
  const raw = parts(sheet).meta.get(CELL_STYLES);
  return raw && typeof raw === "object" ? (raw as CellStyleMap) : {};
}

/** Merge a style patch into cells (`undefined` removes a field). One undo step. */
export function setCellStyles(
  sheet: SheetRef,
  cells: { rowId: string; colId: string }[],
  patch: Record<string, unknown>,
): void {
  if (cells.length === 0) return;
  sheet.doc.transact(() => {
    const meta = parts(sheet).meta;
    const next: CellStyleMap = { ...readCellStyles(sheet) };
    for (const { rowId, colId } of cells) {
      const key = `${rowId}:${colId}`;
      const style: Record<string, unknown> = { ...(next[key] ?? {}) };
      for (const [field, value] of Object.entries(patch)) {
        if (value === undefined) delete style[field];
        else style[field] = value;
      }
      if (Object.keys(style).length) next[key] = style;
      else delete next[key];
    }
    meta.set(CELL_STYLES, next);
  }, LOCAL);
}

/**
 * Row heights a person set by dragging a row edge, in CSS pixels at zoom 1, keyed by row id so
 * they follow the row through inserts, deletes and sorts. The file keeps them as spec §3.8
 * `row_heights` (data row number → px); file.ts converts both ways. A row without an entry
 * grows to fit its wrapped text (or keeps the default height).
 */
export const ROW_HEIGHT_PREFIX = "_rowHeight:";
export type RowHeightMap = Record<string, number>;
export const MIN_ROW_HEIGHT = 16;
export const MAX_ROW_HEIGHT = 600;

export function readRowHeights(meta: Y.Map<unknown>): RowHeightMap {
  const out: RowHeightMap = {};
  // One meta key per row id, so two people resizing different rows both keep theirs and no
  // container is created lazily (two peers creating it at once would lose one).
  meta.forEach((px, key) => {
    if (key.startsWith(ROW_HEIGHT_PREFIX) && typeof px === "number")
      out[key.slice(ROW_HEIGHT_PREFIX.length)] = px;
  });
  return out;
}

/** Make `meta`'s row heights equal `heights`, touching only the entries that differ. */
export function writeRowHeights(meta: Y.Map<unknown>, heights: RowHeightMap): void {
  for (const key of Array.from(meta.keys()))
    if (key.startsWith(ROW_HEIGHT_PREFIX) && !(key.slice(ROW_HEIGHT_PREFIX.length) in heights))
      meta.delete(key);
  for (const [id, px] of Object.entries(heights))
    if (meta.get(ROW_HEIGHT_PREFIX + id) !== px) meta.set(ROW_HEIGHT_PREFIX + id, px);
}

/** Set (or, with `undefined`, clear back to automatic) the height of rows. One undo step. */
export function setRowHeights(sheet: SheetRef, rowIds: string[], height: number | undefined): void {
  if (rowIds.length === 0) return;
  sheet.doc.transact(() => {
    const meta = parts(sheet).meta;
    for (const id of rowIds) {
      if (height === undefined) meta.delete(ROW_HEIGHT_PREFIX + id);
      else
        meta.set(
          ROW_HEIGHT_PREFIX + id,
          Math.round(Math.max(MIN_ROW_HEIGHT, Math.min(MAX_ROW_HEIGHT, height))),
        );
    }
  }, LOCAL);
}

/** Sheet-level frontmatter keys (name, tab colour). `undefined` removes the key. */
export function setSheetField(
  doc: Y.Doc,
  sheetId: string,
  key: "name" | "tab_color",
  value: string | undefined,
): void {
  doc.transact(() => {
    const map = sheetsOf(doc).get(sheetId);
    if (!map) return;
    if (key === "name") {
      if (value) map.set("name", value);
      else map.delete("name");
      return;
    }
    const meta = partsOf(map).meta;
    if (value) meta.set(key, value);
    else meta.delete(key);
  }, LOCAL);
}

/** Top-level frontmatter keys (title, description, author, locale). */
export function setBookField(doc: Y.Doc, key: string, value: string | undefined): void {
  doc.transact(() => {
    if (value) bookOf(doc).set(key, value);
    else bookOf(doc).delete(key);
  }, LOCAL);
}

export { columnLetters } from "./column-letters";
