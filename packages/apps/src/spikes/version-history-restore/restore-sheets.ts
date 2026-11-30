import * as Y from "yjs";
import { replaceDocumentWithExternalText } from "@/text-editor-core/docs-collab/docs-collab-external-write";
import {
  CSV_DIALECT_KEY,
  csvDialectOf,
  parseBook,
  type ParsedBook,
} from "@/sheets-core/src/model/file";
import { newColId, newRowId, newSheetId } from "@/sheets-core/src/model/ids";
import { deleteAllOccurrences, keeperIndex, resolveOrder } from "@/sheets-core/src/model/order";
import { bookToIdForm, type RefScope, type RefSheet } from "@/sheets-core/src/model/refs";
import { applySourceText } from "@/sheets-core/src/model/source-apply";
import {
  bookOf,
  newSheetMap,
  partsOf,
  sheetIds,
  sheetOrderOf,
  sheetsOf,
} from "@/sheets-core/src/model/workbook";
import { withCellBudget } from "@/sheets-core/src/ycsv/parse";
import { registerYcsvShape } from "@/sheets-core/src/collab/register";
import { diffKeys } from "./myers";
import { RESTORE_ORIGIN } from "./restore-docs";

registerYcsvShape();

/**
 * Spike #2399 slice 2 for Sheets.
 * (a) rebuild:   today's outside-write path (shape seed under a salt, old items deleted).
 * (b) identity:  rows matched by content (Myers over whole-row keys), leftovers in the same gap
 *                paired by position, exact-content rows elsewhere treated as moves; order edits
 *                are minimal (no delete-all-and-push), cells written only where they differ.
 * (c) source:    the Source view's `applySourceText` (rows by position, order replaced).
 */
export function restoreSheetByRebuild(ydoc: Y.Doc, text: string, serverState: Uint8Array): void {
  replaceDocumentWithExternalText(ydoc, text, null, "markdown", serverState);
}

export function restoreSheetBySource(ydoc: Y.Doc, text: string): void {
  const r = applySourceText(ydoc, text, RESTORE_ORIGIN);
  if (!r.ok) throw new Error(r.problem.message);
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function setIfChanged(map: Y.Map<unknown>, key: string, value: unknown): void {
  if (value === undefined) {
    if (map.has(key)) map.delete(key);
  } else if (!sameJson(map.get(key), value)) map.set(key, value);
}

/** Order edits that keep every item of ids that stay in place (no delete-all-and-push). */
function syncOrder(order: Y.Array<string>, data: Y.Map<unknown>, target: string[]): void {
  const raw = order.toArray();
  const inRaw = new Set(raw);
  // Only ids the order really holds: rows whose data was just created are not placed yet.
  const current = resolveOrder(raw, data).filter((id) => inRaw.has(id));
  if (sameJson(current, target)) return;
  const want = new Set(target);
  const stay = current.filter((id) => want.has(id));
  const runs = diffKeys(stay, target);
  const stable = new Set<string>();
  for (const r of runs)
    if (r.op === "equal") for (let k = 0; k < r.len; k += 1) stable.add(stay[r.a + k] as string);
  const moving = new Set(stay.filter((id) => !stable.has(id)));
  if (moving.size) deleteAllOccurrences(order, moving);
  for (let i = target.length - 1; i >= 0; i -= 1) {
    const id = target[i] as string;
    if (stable.has(id)) continue;
    const anchor = target[i + 1] ?? null;
    order.insert(keeperIndex(order.toArray(), data, anchor), [id]);
    stable.add(id);
  }
}

type RowStats = { kept: number; edited: number; moved: number; inserted: number; deleted: number };

/** Row id for every target row: by content, then position in the gap, then moves by content. */
function alignRows(
  curIds: string[],
  curKeys: string[],
  curCells: string[][],
  tgtKeys: string[],
  tgtCells: string[][],
  stats: RowStats,
  pairByPosition: boolean,
): string[] {
  const out: (string | null)[] = tgtKeys.map(() => null);
  const runs = diffKeys(curKeys, tgtKeys);
  const looseDel: number[] = [];
  const looseIns: number[] = [];
  let i = 0;
  while (i < runs.length) {
    const run = runs[i] as (typeof runs)[number];
    if (run.op === "equal") {
      for (let k = 0; k < run.len; k += 1) out[run.b + k] = curIds[run.a + k] as string;
      stats.kept += run.len;
      i += 1;
      continue;
    }
    const dels: number[] = [];
    const ins: number[] = [];
    while (i < runs.length && (runs[i] as (typeof runs)[number]).op !== "equal") {
      const r = runs[i] as (typeof runs)[number];
      for (let k = 0; k < r.len; k += 1)
        (r.op === "delete" ? dels : ins).push(r.op === "delete" ? r.a + k : r.b + k);
      i += 1;
    }
    const shares = (c: number, t: number) =>
      (curCells[c] as string[]).some((v, col) => v !== "" && v === (tgtCells[t] as string[])[col]);
    let d = 0;
    for (const t of ins) {
      let p = -1;
      for (let k = d; k < dels.length; k += 1)
        if ((pairByPosition && dels.length === ins.length) || shares(dels[k] as number, t)) {
          p = k;
          break;
        }
      if (p < 0) {
        looseIns.push(t);
        continue;
      }
      looseDel.push(...dels.slice(d, p));
      out[t] = curIds[dels[p] as number] as string;
      stats.edited += 1;
      d = p + 1;
    }
    looseDel.push(...dels.slice(d));
  }
  // Moves: an unmatched current row whose content equals an unmatched target row, then (moved
  // and edited) the most similar one: at least half of the non-empty cells equal, same column.
  const freeDel = new Set(looseDel);
  for (const t of looseIns) {
    const c = [...freeDel].find((d) => curKeys[d] === tgtKeys[t]);
    if (c === undefined) continue;
    out[t] = curIds[c] as string;
    freeDel.delete(c);
    stats.moved += 1;
  }
  const score = (c: number, t: number) => {
    const a = curCells[c] as string[];
    const b = tgtCells[t] as string[];
    let same = 0;
    let filled = 0;
    a.forEach((v, col) => {
      const w = b[col] ?? "";
      if (v !== "" || w !== "") filled += 1;
      if (v !== "" && v === w) same += 1;
    });
    return filled ? same / filled : 0;
  };
  const candidates: [number, number, number][] = [];
  for (const t of looseIns)
    if (out[t] === null)
      for (const c of freeDel) {
        const sc = score(c, t);
        if (sc >= 0.5) candidates.push([sc, c, t]);
      }
  candidates.sort((x, y) => y[0] - x[0] || x[2] - y[2] || x[1] - y[1]);
  for (const [, c, t] of candidates) {
    if (out[t] !== null || !freeDel.has(c)) continue;
    out[t] = curIds[c] as string;
    freeDel.delete(c);
    stats.moved += 1;
  }
  for (const t of looseIns)
    if (out[t] === null) {
      out[t] = newRowId();
      stats.inserted += 1;
    }
  stats.deleted += freeDel.size;
  return out as string[];
}

export function restoreSheetByIdentity(
  ydoc: Y.Doc,
  text: string,
  { pairByPosition = true, rowIdHints }: { pairByPosition?: boolean; rowIdHints?: string[] } = {},
): RowStats {
  const plainCsv = csvDialectOf(ydoc) !== null;
  const parsed: ParsedBook = withCellBudget(() => parseBook(text, { plainCsv }));
  const stats: RowStats = { kept: 0, edited: 0, moved: 0, inserted: 0, deleted: 0 };
  const sheetsMap = sheetsOf(ydoc);
  const existingByRef = new Map<string, string>();
  for (const id of sheetIds(ydoc)) {
    const ref = String(sheetsMap.get(id)?.get("ref") ?? "");
    if (!existingByRef.has(ref)) existingByRef.set(ref, id);
  }

  const refSheets: RefSheet[] = parsed.sheets.map((sheet) => {
    const sheetId = existingByRef.get(sheet.ref) ?? newSheetId();
    const map = sheetsMap.get(sheetId);
    const p = map ? partsOf(map) : null;
    const colByRef = new Map<string, string>();
    const taken = new Set<string>(p ? Array.from(p.colData.keys()) : []);
    if (p)
      for (const colId of resolveOrder(p.colOrder.toArray(), p.colData)) {
        const ref = String(p.colData.get(colId)?.get("ref") ?? "");
        if (!colByRef.has(ref)) colByRef.set(ref, colId);
      }
    const used = new Set<string>();
    const cols = sheet.file.columns.map((column, c) => {
      const ref = column.ref ?? "";
      let colId = colByRef.get(ref);
      if (!colId || used.has(colId)) {
        colId = newColId(taken);
        taken.add(colId);
      }
      used.add(colId);
      return { colId, ref, header: sheet.file.header[c] ?? "" };
    });
    // Rows: compare in the target's columns (by ref), in file form.
    const curIds = p ? resolveOrder(p.rowOrder.toArray(), p.rowData) : [];
    // Current rows straight from the doc (the text drops trailing empty rows). Formulas are in
    // id form here and file form in the target, so a formula cell never matches (spike limit).
    const tgtRefs = sheet.file.columns.map((c) => c.ref ?? "");
    const curCells = curIds.map((rowId) => {
      const cells = p?.rowData.get(rowId);
      return tgtRefs.map((ref) => {
        const colId = colByRef.get(ref);
        return (colId && cells?.get(colId)) || "";
      });
    });
    const tgtCells = sheet.file.rows.map((row) => tgtRefs.map((_, c) => row[c] ?? ""));
    // Optional: the row ids the version had (if a version stored them), for the first sheet.
    if (rowIdHints && sheet === parsed.sheets[0] && rowIdHints.length === tgtCells.length) {
      const live = new Set(curIds);
      const rowIds = rowIdHints.map((id) => (live.has(id) ? id : newRowId()));
      for (const id of rowIds) {
        if (live.has(id)) stats.kept += 1;
        else stats.inserted += 1;
      }
      return { sheetId, ref: sheet.ref, cols, rowIds };
    }
    const rowIds = alignRows(
      curIds,
      curCells.map((r) => JSON.stringify(r)),
      curCells,
      tgtCells.map((r) => JSON.stringify(r)),
      tgtCells,
      stats,
      pairByPosition,
    );
    return { sheetId, ref: sheet.ref, cols, rowIds };
  });
  const byRef = new Map(refSheets.map((s) => [s.ref, s]));
  const byId = new Map(refSheets.map((s) => [s.sheetId, s]));

  ydoc.transact(() => {
    const book = bookOf(ydoc);
    const { [CSV_DIALECT_KEY]: _dialect, ...fields } = parsed.book;
    const bookWant = book.has(CSV_DIALECT_KEY)
      ? { ...fields, [CSV_DIALECT_KEY]: book.get(CSV_DIALECT_KEY) }
      : fields;
    for (const key of Array.from(book.keys())) if (!(key in bookWant)) book.delete(key);
    for (const [key, value] of Object.entries(bookWant)) setIfChanged(book, key, value);

    const keep = new Set(refSheets.map((s) => s.sheetId));
    for (const id of Array.from(sheetsMap.keys())) if (!keep.has(id)) sheetsMap.delete(id);

    parsed.sheets.forEach((sheet, s) => {
      const ref = refSheets[s] as RefSheet;
      const scope: RefScope = {
        self: ref,
        byRef: (r) => byRef.get(r) ?? null,
        byId: (id) => byId.get(id) ?? null,
      };
      let map = sheetsMap.get(ref.sheetId);
      if (!map) {
        map = newSheetMap(sheet.ref, sheet.name);
        sheetsMap.set(ref.sheetId, map);
      }
      setIfChanged(map, "ref", sheet.ref);
      setIfChanged(
        map,
        "name",
        sheet.name !== undefined && sheet.name !== sheet.ref ? sheet.name : undefined,
      );
      const p = partsOf(map);
      for (const key of Array.from(p.meta.keys()))
        if (!key.startsWith("_") && !(key in sheet.meta)) p.meta.delete(key);
      for (const [key, value] of Object.entries(sheet.meta)) setIfChanged(p.meta, key, value);

      const colIds = ref.cols.map((col) => col.colId);
      const keepCols = new Set(colIds);
      for (const colId of Array.from(p.colData.keys()))
        if (!keepCols.has(colId)) p.colData.delete(colId);
      sheet.file.columns.forEach((column, c) => {
        const colId = colIds[c] as string;
        const { ref: colRef, name, type, width, ...rest } = column;
        let colMap = p.colData.get(colId);
        if (!colMap) {
          colMap = new Y.Map<unknown>();
          p.colData.set(colId, colMap);
        }
        setIfChanged(colMap, "ref", colRef ?? "");
        setIfChanged(colMap, "name", name);
        setIfChanged(colMap, "type", type);
        setIfChanged(colMap, "rest", Object.keys(rest).length > 0 ? rest : undefined);
        setIfChanged(colMap, "width", typeof width === "number" ? width : undefined);
      });
      syncOrder(p.colOrder, p.colData as Y.Map<unknown>, colIds);

      const keepRows = new Set(ref.rowIds);
      const gone = new Set(
        resolveOrder(p.rowOrder.toArray(), p.rowData).filter((id) => !keepRows.has(id)),
      );
      if (gone.size) deleteAllOccurrences(p.rowOrder, gone);
      for (const rowId of Array.from(p.rowData.keys()))
        if (!keepRows.has(rowId)) p.rowData.delete(rowId);
      sheet.file.rows.forEach((row, r) => {
        const rowId = ref.rowIds[r] as string;
        let cells = p.rowData.get(rowId);
        if (!cells) {
          cells = new Y.Map<string>();
          p.rowData.set(rowId, cells);
        }
        const next = new Map<string, string>();
        row.forEach((value, c) => {
          const colId = colIds[c];
          if (!colId || value === "") return;
          next.set(colId, value.startsWith("=") ? bookToIdForm(value, scope) : value);
        });
        for (const colId of Array.from(cells.keys())) if (!next.has(colId)) cells.delete(colId);
        for (const [colId, value] of next) if (cells.get(colId) !== value) cells.set(colId, value);
      });
      syncOrder(p.rowOrder, p.rowData as Y.Map<unknown>, ref.rowIds);
    });
    syncOrder(
      sheetOrderOf(ydoc),
      sheetsMap as Y.Map<unknown>,
      refSheets.map((s) => s.sheetId),
    );
  }, RESTORE_ORIGIN);
  return stats;
}
