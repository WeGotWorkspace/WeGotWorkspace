import * as Y from "yjs";
import { diffKeys, type Run } from "@/lib/versions/restore-myers";
import { csvDialectOf, docRefScope, parseBook, type ParsedBook } from "../model/file";
import { newColId, newRowId, newSheetId } from "../model/ids";
import { deleteAllOccurrences, keeperIndex, resolveOrder } from "../model/order";
import { bookToFileForm, type RefScope, type RefSheet } from "../model/refs";
import { planColumns, sheetIdsByRef, writeParsedBook } from "../model/source-apply";
import { partsOf, sheetsOf, type SheetParts } from "../model/workbook";
import { withCellBudget } from "../ycsv/parse";
import { hash53 } from "./shape";

/**
 * The identity restore for a workbook (Epic #2399, spec § Restore in an open editor; the
 * restore spike's Sheets strategy (b′)). `.ycsv` has no row ids, so rows are matched by
 * content first:
 *
 * 1. Sheets by ref, columns by ref within their sheet (as the Source view does).
 * 2. Rows: Myers over whole-row content (in the target's columns). Equal rows keep their id.
 * 3. In each changed gap: rows paired in order when they share an equal non-empty cell in
 *    the same column (an edited row). Never by position alone: that would put an offline
 *    peer's cell edit into an unrelated record.
 * 4. Rows anywhere with identical content: a move (the id stays).
 * 5. Then rows at least half equal (non-empty cells, same column): moved and edited.
 * 6. Every other target row is new; every other current row is deleted.
 * 7. Order edits are minimal: rows that stay in relative order keep their order items; cells
 *    are written only where they differ.
 *
 * Formula cells of the current rows are converted to file form (current row and column ids)
 * before they are compared with the version's text.
 * Runs inside the caller's transaction.
 */
export type RowStats = {
  kept: number;
  edited: number;
  moved: number;
  inserted: number;
  deleted: number;
};

type IdMint = {
  row: () => string;
  col: (taken: { has(id: string): boolean }) => string;
  sheet: () => string;
};

/** Random ids, or ids from `salt` so every client restoring the same state mints the same. */
function idMint(salt: string | undefined): IdMint {
  if (salt === undefined) return { row: newRowId, col: newColId, sheet: newSheetId };
  let n = 0;
  const next = (kind: string, size: number) =>
    hash53(`${salt}\u0000${kind}\u0000${n++}`).toString(36).padStart(size, "0").slice(-size);
  return {
    row: () => `r_${next("row", 10)}`,
    col: (taken) => {
      for (;;) {
        const id = `c${next("col", 3)}`;
        if (!taken.has(id)) return id;
      }
    },
    sheet: () => `s_${next("sheet", 8)}`,
  };
}

/** Order edits that keep every item of ids that stay in place (no delete-all-and-push). */
function syncOrder(order: Y.Array<string>, data: Y.Map<unknown>, target: string[]): void {
  const want = new Set(target);
  const gone = new Set(order.toArray().filter((id) => !want.has(id)));
  if (gone.size) deleteAllOccurrences(order, gone);
  const raw = order.toArray();
  const inRaw = new Set(raw);
  // Only ids the order really holds: rows whose data was just created are not placed yet.
  const current = resolveOrder(raw, data).filter((id) => inRaw.has(id));
  if (JSON.stringify(current) === JSON.stringify(target)) return;
  const stay = current.filter((id) => want.has(id));
  const stable = new Set<string>();
  for (const r of diffKeys(stay, target))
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

/** Above this many (insert, delete) pairs, row pairing is skipped; those rows get fresh ids. */
const MAX_PAIR_CELLS = 250_000;

type RowTable = { keys: string[]; cells: string[][] };

/** Pairs inside changed gaps (step 3); returns the unpaired current and target rows. */
function pairInGaps(
  cur: RowTable,
  tgt: RowTable,
  curIds: string[],
  out: (string | null)[],
  stats: RowStats,
): { looseDel: number[]; looseIns: number[] } {
  const runs = diffKeys(cur.keys, tgt.keys);
  const looseDel: number[] = [];
  const looseIns: number[] = [];
  const shares = (c: number, t: number) =>
    (cur.cells[c] as string[]).some((v, col) => v !== "" && v === (tgt.cells[t] as string[])[col]);
  let i = 0;
  while (i < runs.length) {
    const run = runs[i] as Run;
    if (run.op === "equal") {
      for (let k = 0; k < run.len; k += 1) out[run.b + k] = curIds[run.a + k] as string;
      stats.kept += run.len;
      i += 1;
      continue;
    }
    const dels: number[] = [];
    const ins: number[] = [];
    while (i < runs.length && (runs[i] as Run).op !== "equal") {
      const r = runs[i] as Run;
      for (let k = 0; k < r.len; k += 1)
        (r.op === "delete" ? dels : ins).push(r.op === "delete" ? r.a + k : r.b + k);
      i += 1;
    }
    if (dels.length * ins.length > MAX_PAIR_CELLS) {
      looseDel.push(...dels);
      looseIns.push(...ins);
      continue;
    }
    let d = 0;
    for (const t of ins) {
      let p = -1;
      for (let k = d; k < dels.length; k += 1)
        if (shares(dels[k] as number, t)) {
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
  return { looseDel, looseIns };
}

/** Row id for every target row: by content, then shared cells in the gap, then moves. */
function alignRows(
  curIds: string[],
  cur: RowTable,
  tgt: RowTable,
  stats: RowStats,
  mint: IdMint,
): string[] {
  const out: (string | null)[] = tgt.keys.map(() => null);
  const { looseDel, looseIns } = pairInGaps(cur, tgt, curIds, out, stats);
  const freeDel = new Set(looseDel);
  // Free deletes by content; ascending order is reversed so pop() takes the first.
  const byKey = new Map<string, number[]>();
  for (const d of [...looseDel].sort((x, y) => y - x)) {
    const key = cur.keys[d] as string;
    const list = byKey.get(key);
    if (list) list.push(d);
    else byKey.set(key, [d]);
  }
  for (const t of looseIns) {
    const c = byKey.get(tgt.keys[t] as string)?.pop();
    if (c === undefined) continue;
    out[t] = curIds[c] as string;
    freeDel.delete(c);
    stats.moved += 1;
  }
  const score = (c: number, t: number) => {
    const a = cur.cells[c] as string[];
    const b = tgt.cells[t] as string[];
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
  const unpaired = looseIns.filter((t) => out[t] === null);
  if (unpaired.length * freeDel.size <= MAX_PAIR_CELLS)
    for (const t of unpaired)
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
      out[t] = mint.row();
      stats.inserted += 1;
    }
  stats.deleted += freeDel.size;
  return out as string[];
}

/** Columns by ref (ids kept), and row ids aligned by content, for one target sheet. */
function planSheet(
  scope: RefScope | null,
  sheet: ParsedBook["sheets"][number],
  sheetId: string,
  p: SheetParts | null,
  stats: RowStats,
  mint: IdMint,
): RefSheet {
  const { cols, colByRef } = planColumns(sheet, p, mint.col);
  const curIds = p ? resolveOrder(p.rowOrder.toArray(), p.rowData) : [];
  const tgtRefs = sheet.file.columns.map((c) => c.ref ?? "");
  const curCells = curIds.map((rowId) => {
    const cells = p?.rowData.get(rowId);
    return tgtRefs.map((ref) => {
      const colId = colByRef.get(ref);
      const text = (colId && cells?.get(colId)) || "";
      // A stored formula is in id form; the version's text is file form.
      return scope && text.startsWith("=") ? bookToFileForm(text, scope) : text;
    });
  });
  const tgtCells = sheet.file.rows.map((row) => tgtRefs.map((_, c) => row[c] ?? ""));
  const rowIds = alignRows(
    curIds,
    { keys: curCells.map((r) => JSON.stringify(r)), cells: curCells },
    { keys: tgtCells.map((r) => JSON.stringify(r)), cells: tgtCells },
    stats,
    mint,
  );
  return { sheetId, ref: sheet.ref, cols, rowIds };
}

export function restoreWorkbookToText(
  doc: Y.Doc,
  text: string,
  { idSalt }: { idSalt?: string } = {},
): RowStats {
  const plainCsv = csvDialectOf(doc) !== null;
  const parsed: ParsedBook = withCellBudget(() => parseBook(text, { plainCsv }));
  const stats: RowStats = { kept: 0, edited: 0, moved: 0, inserted: 0, deleted: 0 };
  const mint = idMint(idSalt);
  const sheetsMap = sheetsOf(doc);
  const existingByRef = sheetIdsByRef(doc);
  const scopeCache = new Map<string, RefSheet>();
  const refSheets = parsed.sheets.map((sheet) => {
    const sheetId = existingByRef.get(sheet.ref) ?? mint.sheet();
    const map = sheetsMap.get(sheetId);
    const scope = map ? docRefScope(doc, sheetId, scopeCache) : null;
    return planSheet(scope, sheet, sheetId, map ? partsOf(map) : null, stats, mint);
  });
  doc.transact(() => writeParsedBook(doc, parsed, refSheets, syncOrder));
  return stats;
}
