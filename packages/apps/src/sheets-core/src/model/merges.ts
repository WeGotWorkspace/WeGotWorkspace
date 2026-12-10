import * as Y from "yjs";
import { HEADER_ROW } from "../formula/eval";
import { bookToFileForm, bookToIdForm, type RefScope } from "./refs";
import { CELL_META, type CellMetaMap } from "./cell-meta";
import { resolveOrder } from "./order";
import { UNQUOTED_DOLLAR } from "./cell-wrap-file";
import { LOCAL, partsOf, sheetsOf, type SheetParts } from "./workbook";

/**
 * Merged cells (YCSV §3.8 `merges`). The file holds ranges as addresses (`prijs1:aantal3`);
 * the doc holds them by row and column id under the editor key {@link MERGES}, so a merge
 * follows its rows and columns when others insert, delete or sort (the same reason formulas
 * are stored by id). Conversion happens at the file boundary (`file.ts`, `source-apply.ts`).
 *
 * Rules (documented in the spec, §3.8):
 * - the top-left cell holds the value; the other cells of a merge are empty, always: a merge
 *   asks first when they are not, and a write to one is dropped;
 * - a merge covers data rows only (not the column names row), at least two cells;
 * - rows inside a merge are not reordered by a sort.
 */
export const MERGES = "_merges";

/** A merge by id: its corners. */
export type MergeIds = { r1: string; c1: string; r2: string; c2: string };
/** A merge by position in the current row and column order. */
export type MergeRange = { r1: number; c1: number; r2: number; c2: number };

/**
 * One merge per meta key (`_merge:<r1>:<c1>:<r2>:<c2>`, the corner ids), like row heights. The
 * extent is part of the key, so a shrink is a new key and cannot collide with the old extent.
 */
export const MERGE_PREFIX = "_merge:";
const mergeKey = (m: MergeIds) => `${MERGE_PREFIX}${m.r1}:${m.c1}:${m.r2}:${m.c2}`;
/**
 * A removed merge leaves a tombstone (`_nomerge:<r1>:<c1>:<r2>:<c2>`) so a peer that still reads
 * the legacy {@link MERGES} array cannot bring it back by writing it out again (a Y.Map set
 * races a delete last-write-wins).
 */
const TOMB_PREFIX = "_nomerge:";
const tombKey = (m: MergeIds) => `${TOMB_PREFIX}${m.r1}:${m.c1}:${m.r2}:${m.c2}`;
const isMergeIds = (v: unknown): v is MergeIds =>
  !!v &&
  typeof v === "object" &&
  ["r1", "c1", "r2", "c2"].every((k) => typeof (v as Record<string, unknown>)[k] === "string");

/**
 * The merges of a sheet by id, sorted by key (the same on every peer). Two people who merge
 * different ranges at once each write their own key, so both survive. Docs from before this
 * kept one array under {@link MERGES}; it is still read (entries with the same key as a
 * per-merge key lose to it) and goes away on the next write ({@link writeMergeIds}).
 */
export function readMergeIds(meta: Y.Map<unknown>): MergeIds[] {
  const byKey = new Map<string, MergeIds>();
  const live = (m: MergeIds) => !meta.has(tombKey(m));
  const legacy = meta.get(MERGES);
  if (Array.isArray(legacy))
    for (const m of legacy) if (isMergeIds(m) && live(m)) byKey.set(mergeKey(m), m);
  meta.forEach((value, key) => {
    if (key.startsWith(MERGE_PREFIX) && isMergeIds(value) && live(value)) byKey.set(key, value);
  });
  return [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, m]) => m);
}

const sameMerge = (a: unknown, b: MergeIds) =>
  isMergeIds(a) && a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;

/**
 * Make the sheet hold exactly `merges`: only keys that differ are touched (so peers' others stay).
 * What this write drops (legacy entries included) gets a tombstone; `fresh` are merges the user
 * just created or the file asked for, whose tombstone is cleared.
 */
export function writeMergeIds(
  meta: Y.Map<unknown>,
  merges: readonly MergeIds[],
  fresh: readonly MergeIds[] = [],
): void {
  const want = new Map(merges.map((m) => [mergeKey(m), m]));
  const wantTombs = new Set(merges.map(tombKey));
  const bury = (value: unknown) => {
    if (isMergeIds(value) && !wantTombs.has(tombKey(value))) meta.set(tombKey(value), true);
  };
  const legacy = meta.get(MERGES);
  if (Array.isArray(legacy)) for (const m of legacy) bury(m);
  for (const key of [...meta.keys()])
    if (key.startsWith(MERGE_PREFIX) && !want.has(key)) {
      bury(meta.get(key));
      meta.delete(key);
    }
  for (const [key, m] of want)
    if (!sameMerge(meta.get(key), m)) meta.set(key, { r1: m.r1, c1: m.c1, r2: m.r2, c2: m.c2 });
  for (const m of fresh) if (meta.has(tombKey(m))) meta.delete(tombKey(m));
  if (meta.has(MERGES)) meta.delete(MERGES);
}

/** Positions of every merge that still has both of its corners; normalised and at least 2 cells. */
export function resolveMerges(
  merges: readonly MergeIds[],
  rowIndex: ReadonlyMap<string, number>,
  colIndex: ReadonlyMap<string, number>,
): MergeRange[] {
  const all: MergeRange[] = [];
  for (const m of merges) {
    const ra = rowIndex.get(m.r1);
    const rb = rowIndex.get(m.r2);
    const ca = colIndex.get(m.c1);
    const cb = colIndex.get(m.c2);
    if (ra === undefined || rb === undefined || ca === undefined || cb === undefined) continue;
    const range = {
      r1: Math.min(ra, rb),
      r2: Math.max(ra, rb),
      c1: Math.min(ca, cb),
      c2: Math.max(ca, cb),
    };
    if (range.r1 !== range.r2 || range.c1 !== range.c2) all.push(range);
  }
  const byPosition = (a: MergeRange, b: MergeRange) => a.r1 - b.r1 || a.c1 - b.c1;
  if (all.length < 2) return all;
  // Concurrent edits (a merge and a row move) can leave two merges overlapping. Every peer
  // keeps the same valid set: the one that starts first (top, then left), then the larger,
  // wins; a merge that overlaps a kept one is not drawn, not exported and not saved.
  const area = (m: MergeRange) => (m.r2 - m.r1 + 1) * (m.c2 - m.c1 + 1);
  const ranked = [...all].sort((a, b) => byPosition(a, b) || area(b) - area(a));
  const kept: MergeRange[] = [];
  for (const m of ranked) if (!kept.some((k) => intersects(k, m))) kept.push(m);
  return kept.sort(byPosition);
}

export const intersects = (a: MergeRange, b: MergeRange): boolean =>
  a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;

/** The merge a cell is in, if any. */
export function mergeAt(
  merges: readonly MergeRange[] | undefined,
  r: number,
  c: number,
): MergeRange | undefined {
  if (!merges) return undefined;
  for (const m of merges) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return m;
  return undefined;
}

/**
 * Grow a range until it holds every merge it touches whole (a selection never cuts a merge in
 * half). Merges are disjoint, so this ends after a few rounds.
 */
export function expandToMerges(range: MergeRange, merges: readonly MergeRange[]): MergeRange {
  let out = range;
  for (let again = true; again;) {
    again = false;
    for (const m of merges) {
      if (!intersects(out, m)) continue;
      const next = {
        r1: Math.min(out.r1, m.r1),
        c1: Math.min(out.c1, m.c1),
        r2: Math.max(out.r2, m.r2),
        c2: Math.max(out.c2, m.c2),
      };
      if (next.r1 !== out.r1 || next.c1 !== out.c1 || next.r2 !== out.r2 || next.c2 !== out.c2) {
        out = next;
        again = true;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- file boundary

const idRef = (ref: string, rowId: string) =>
  /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/.test(ref)
    ? `${ref}@${rowId}`
    : `'${ref.replaceAll("'", "''")}'@${rowId}`;

/** File form (`prijs1:aantal3`, any address §3.6 allows) to ids. What cannot be placed is dropped. */
export function mergesFromFile(value: unknown, scope: RefScope): MergeIds[] {
  if (!Array.isArray(value)) return [];
  const cols = scope.self.cols;
  const byRef = new Map(cols.map((col) => [col.ref.toLowerCase(), col.colId]));
  const out: MergeIds[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !entry.includes(":")) continue;
    const id = bookToIdForm(`=${entry.replace(UNQUOTED_DOLLAR, "")}`, scope);
    const m = /^=(.+?)@([A-Za-z0-9_]+):(.+?)@([A-Za-z0-9_]+)$/.exec(id);
    if (!m) continue;
    const unquote = (ref: string) =>
      ref.startsWith("'") ? ref.slice(1, -1).replaceAll("''", "'") : ref;
    const c1 = byRef.get(unquote(m[1] as string).toLowerCase());
    const c2 = byRef.get(unquote(m[3] as string).toLowerCase());
    const r1 = m[2] as string;
    const r2 = m[4] as string;
    if (!c1 || !c2 || r1 === HEADER_ROW || r2 === HEADER_ROW) continue;
    if (!scope.self.rowIds.includes(r1) || !scope.self.rowIds.includes(r2)) continue;
    out.push({ r1, c1, r2, c2 });
  }
  return disjoint(
    out,
    scope.self.rowIds,
    cols.map((col) => col.colId),
  );
}

/** Drop a merge that overlaps an earlier one (a hand-edited file): the first wins. */
function disjoint(merges: MergeIds[], rowIds: string[], colIds: string[]): MergeIds[] {
  const rowIndex = new Map(rowIds.map((id, i) => [id, i]));
  const colIndex = new Map(colIds.map((id, i) => [id, i]));
  const kept: MergeIds[] = [];
  const ranges: MergeRange[] = [];
  merges.forEach((m, i) => {
    const [range] = resolveMerges([m], rowIndex, colIndex);
    if (!range || ranges.some((other) => intersects(other, range))) return;
    ranges.push(range);
    kept.push(merges[i] as MergeIds);
  });
  return kept;
}

/** Ids to file form (`prijs1:aantal3`) in row-major order; a merge with a lost corner is dropped. */
export function mergesToFile(merges: readonly MergeIds[], scope: RefScope): string[] {
  const refOf = new Map(scope.self.cols.map((col) => [col.colId, col.ref]));
  const out: { text: string; r: number; c: number }[] = [];
  const rowIndex = new Map(scope.self.rowIds.map((id, i) => [id, i]));
  const colIndex = new Map(scope.self.cols.map((col, i) => [col.colId, i]));
  const valid = new Set(resolveMerges(merges, rowIndex, colIndex).map((r) => JSON.stringify(r)));
  for (const m of merges) {
    const [range] = resolveMerges([m], rowIndex, colIndex);
    if (!range || !valid.has(JSON.stringify(range))) continue;
    const a = refOf.get(m.c1);
    const b = refOf.get(m.c2);
    if (!a || !b) continue;
    // Write the corners top-left to bottom-right, whatever order the ids were stored in.
    const rows = [m.r1, m.r2].sort((x, y) => (rowIndex.get(x) ?? 0) - (rowIndex.get(y) ?? 0));
    const colsOrdered = [
      { ref: a, i: colIndex.get(m.c1) ?? 0 },
      { ref: b, i: colIndex.get(m.c2) ?? 0 },
    ].sort((x, y) => x.i - y.i);
    const text = bookToFileForm(
      `=${idRef(colsOrdered[0]!.ref, rows[0]!)}:${idRef(colsOrdered[1]!.ref, rows[1]!)}`,
      scope,
    ).slice(1);
    if (text.includes("#REF!")) continue;
    out.push({ text, r: range.r1, c: range.c1 });
  }
  return out.sort((x, y) => x.r - y.r || x.c - y.c).map((x) => x.text);
}

// ---------------------------------------------------------------- gestures

type SheetRef = { doc: Y.Doc; id: string };

function parts(sheet: SheetRef): SheetParts {
  const map = sheetsOf(sheet.doc).get(sheet.id);
  if (!map) throw new Error(`no sheet ${sheet.id}`);
  return partsOf(map);
}

const orders = (p: SheetParts) => {
  const rows = resolveOrder(p.rowOrder.toArray(), p.rowData);
  const cols = resolveOrder(p.colOrder.toArray(), p.colData);
  return {
    rows,
    cols,
    rowIndex: new Map(rows.map((id, i) => [id, i])),
    colIndex: new Map(cols.map((id, i) => [id, i])),
  };
};

/** The merges of a sheet by position (from the live arrays; fine inside a transaction). */
export function mergesNow(sheet: SheetRef): MergeRange[] {
  const p = parts(sheet);
  const o = orders(p);
  return resolveMerges(readMergeIds(p.meta), o.rowIndex, o.colIndex);
}

/**
 * Where rows may be inserted "before row `r`" without landing inside a merge (an insert inside
 * a merge grows it, and the new rows' cells would be covered): the top row of the merge
 * instead, so the rows go above it. A row that is no merge's inside (or its top row) stays.
 */
export function insertRowOutsideMerges(sheet: SheetRef, r: number): number {
  const merges = mergesNow(sheet);
  let at = r;
  for (let again = true; again;) {
    again = false;
    for (const m of merges)
      if (at > m.r1 && at <= m.r2) {
        at = m.r1;
        again = true;
      }
  }
  return at;
}

/** {@link insertRowOutsideMerges} for columns: the left column of the merge it would land inside. */
export function insertColOutsideMerges(sheet: SheetRef, c: number): number {
  const merges = mergesNow(sheet);
  let at = c;
  for (let again = true; again;) {
    again = false;
    for (const m of merges)
      if (at > m.c1 && at <= m.c2) {
        at = m.c1;
        again = true;
      }
  }
  return at;
}

/** Cells in `range` other than the top-left one that hold something: what a merge would clear. */
export function mergeLoss(sheet: SheetRef, range: MergeRange): number {
  const p = parts(sheet);
  const o = orders(p);
  let n = 0;
  for (let r = range.r1; r <= range.r2; r += 1) {
    const cells = p.rowData.get(o.rows[r] ?? "");
    for (let c = range.c1; c <= range.c2; c += 1) {
      if (r === range.r1 && c === range.c1) continue;
      if ((cells?.get(o.cols[c] ?? "") ?? "") !== "") n += 1;
    }
  }
  return n;
}

/**
 * Merge `range` into one cell: the top-left value stays, the other cells are cleared, and any
 * merge inside the range is absorbed. The caller grows the range to whole merges first
 * ({@link expandToMerges}) and asks the person when {@link mergeLoss} is more than 0.
 * Returns false when there is nothing to merge (one cell).
 */
export function mergeCells(sheet: SheetRef, range: MergeRange): boolean {
  if (range.r1 === range.r2 && range.c1 === range.c2) return false;
  let done = false;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const o = orders(p);
    const rowIds = o.rows.slice(range.r1, range.r2 + 1);
    const colIds = o.cols.slice(range.c1, range.c2 + 1);
    if (!rowIds.length || !colIds.length) return;
    const ids = readMergeIds(p.meta).filter((m) => {
      const [at] = resolveMerges([m], o.rowIndex, o.colIndex);
      return !at || !intersects(at, range);
    });
    const held = p.meta.get(CELL_META) as CellMetaMap | undefined;
    const keptMeta: CellMetaMap | null = held ? { ...held } : null;
    rowIds.forEach((rowId, i) => {
      const cells = p.rowData.get(rowId);
      colIds.forEach((colId, j) => {
        if (i === 0 && j === 0) return;
        cells?.delete(colId);
        if (keptMeta) delete keptMeta[`${rowId}:${colId}`];
      });
    });
    if (keptMeta && Object.keys(keptMeta).length !== Object.keys(held ?? {}).length) {
      if (Object.keys(keptMeta).length) p.meta.set(CELL_META, keptMeta);
      else p.meta.delete(CELL_META);
    }
    ids.push({
      r1: rowIds[0] as string,
      c1: colIds[0] as string,
      r2: rowIds[rowIds.length - 1] as string,
      c2: colIds[colIds.length - 1] as string,
    });
    writeMergeIds(p.meta, ids, ids.slice(-1));
    done = true;
  }, LOCAL);
  return done;
}

/** The corners of a range as row and column ids, to survive inserts and deletes until used. */
export function rangeIds(sheet: SheetRef, range: MergeRange): MergeIds | undefined {
  const o = orders(parts(sheet));
  const r1 = o.rows[range.r1];
  const r2 = o.rows[range.r2];
  const c1 = o.cols[range.c1];
  const c2 = o.cols[range.c2];
  return r1 && r2 && c1 && c2 ? { r1, c1, r2, c2 } : undefined;
}

/**
 * {@link mergeCells} for a range held by ids ({@link rangeIds}): the corners are resolved now,
 * so a row or column a peer inserted or deleted meanwhile cannot move the merge onto other
 * cells. Does nothing when a corner is gone.
 */
export function mergeCellsByIds(sheet: SheetRef, ids: MergeIds): boolean {
  let done = false;
  sheet.doc.transact(() => {
    const o = orders(parts(sheet));
    const [range] = resolveMerges([ids], o.rowIndex, o.colIndex);
    if (range) done = mergeCells(sheet, range);
  }, LOCAL);
  return done;
}

/** Split every merge the ranges touch. The cells stay where they are (the others are empty). */
export function unmergeCells(sheet: SheetRef, ranges: readonly MergeRange[]): boolean {
  let done = false;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const o = orders(p);
    const ids = readMergeIds(p.meta);
    const next = ids.filter((m) => {
      const [at] = resolveMerges([m], o.rowIndex, o.colIndex);
      return !at || !ranges.some((range) => intersects(at, range));
    });
    if (next.length === ids.length) return;
    writeMergeIds(p.meta, next);
    done = true;
  }, LOCAL);
  return done;
}

/** The rows a merge covers, as ids, for a before/after comparison around a move. */
const spans = (p: SheetParts) => {
  const o = orders(p);
  return readMergeIds(p.meta).map((m) => {
    const [at] = resolveMerges([m], o.rowIndex, o.colIndex);
    return {
      m,
      rows: at ? o.rows.slice(at.r1, at.r2 + 1) : [],
      cols: at ? o.cols.slice(at.c1, at.c2 + 1) : [],
    };
  });
};

/**
 * Call inside the transaction of a move, around it: a merge whose rows (or columns) are no
 * longer the same block afterwards is split rather than left swallowing other cells.
 */
export function keepMergesAcross(sheet: SheetRef, move: () => void): void {
  const p = parts(sheet);
  if (readMergeIds(p.meta).length === 0) {
    move();
    return;
  }
  const before = spans(p);
  move();
  const after = spans(p);
  const same = (a: string[], b: string[]) => {
    if (a.length !== b.length) return false;
    const set = new Set(a);
    return b.every((id) => set.has(id));
  };
  const kept = before
    .filter((b, i) => {
      const a = after[i];
      return a && a.rows.length > 0 && same(a.rows, b.rows) && same(a.cols, b.cols);
    })
    .map((b) => b.m);
  if (kept.length !== before.length) writeMergeIds(p.meta, kept);
}

/**
 * After rows or columns are deleted (call it after the delete, with the ids that went): a
 * merge shrinks to the rows and columns it still has; with fewer than two cells it is gone.
 * `before` is {@link spans}-like data taken before the delete.
 */
export function snapshotMerges(sheet: SheetRef) {
  return spans(parts(sheet));
}

export function shrinkMergesAfterDelete(
  sheet: SheetRef,
  before: ReturnType<typeof snapshotMerges>,
): void {
  const p = parts(sheet);
  if (before.length === 0) return;
  const o = orders(p);
  const next: MergeIds[] = [];
  for (const b of before) {
    const rows = b.rows.filter((id) => o.rowIndex.has(id));
    const cols = b.cols.filter((id) => o.colIndex.has(id));
    if (!rows.length || !cols.length || (rows.length === 1 && cols.length === 1)) continue;
    next.push({
      r1: rows[0] as string,
      c1: cols[0] as string,
      r2: rows[rows.length - 1] as string,
      c2: cols[cols.length - 1] as string,
    });
  }
  const key = (m: MergeIds) => `${m.r1}|${m.c1}|${m.r2}|${m.c2}`;
  const same = (a: MergeIds[], b: MergeIds[]) =>
    a.length === b.length && a.every((m, i) => key(m) === key(b[i] as MergeIds));
  const held = readMergeIds(p.meta);
  if (same(next, held)) return;
  // An extent this delete creates may match one that was unmerged or absorbed earlier: clear its
  // tombstone. Merges already live keep theirs (deleting it would race a concurrent unmerge).
  const live = new Set(held.map(key));
  writeMergeIds(
    p.meta,
    next,
    next.filter((m) => !live.has(key(m))),
  );
}

/** Ids of the rows that sit inside a merge (they stay where they are in a sort). */
export function mergedRowIds(sheet: SheetRef): Set<string> {
  const out = new Set<string>();
  for (const s of spans(parts(sheet))) for (const id of s.rows) out.add(id);
  return out;
}

/** Cells a write may not reach: inside a merge, but not its top-left cell. */
export function coveredCells(sheet: SheetRef): Set<string> {
  const p = parts(sheet);
  const o = orders(p);
  const out = new Set<string>();
  for (const m of resolveMerges(readMergeIds(p.meta), o.rowIndex, o.colIndex))
    for (let r = m.r1; r <= m.r2; r += 1)
      for (let c = m.c1; c <= m.c2; c += 1)
        if (r !== m.r1 || c !== m.c1) out.add(`${o.rows[r]}:${o.cols[c]}`);
  return out;
}

/** A multi-row merge that touches a frozen row or column is drawn row by row, one piece per pane. */
export function drawnByRow(m: MergeRange, frozen: number, frozenCols: number): boolean {
  return m.r2 > m.r1 && (m.r1 < frozen || m.c1 < frozenCols);
}

/** The first row of a merge that has height (a hidden top row moves the drawn cell down); -1 if all are hidden. */
export function firstShownRow(m: MergeRange, hidden: (r: number) => boolean): number {
  for (let r = m.r1; r <= m.r2; r += 1) if (!hidden(r)) return r;
  return -1;
}

/**
 * "r1:rowId;" for each merge that continues on row `r` and shows the top-left value there: one
 * drawn row by row (see `drawnByRow`), or one whose top row is hidden (drawn from its first
 * visible row).
 */
export function byRowAnchors(
  merges: readonly MergeRange[],
  r: number,
  frozen: number,
  frozenCols: number,
  rowIdAt: (r: number) => string | undefined,
  hidden: (r: number) => boolean = () => false,
): string {
  let out = "";
  for (const m of merges)
    if (r > m.r1 && r <= m.r2 && (drawnByRow(m, frozen, frozenCols) || hidden(m.r1)))
      out += `${m.r1}:${rowIdAt(m.r1) ?? ""};`;
  return out;
}

/** A range that is exactly one merge, as its top-left cell; any other range as it is. */
export function wholeMergeAsCell<R extends { r1: number; c1: number; r2: number; c2: number }>(
  range: R,
  merges: readonly MergeRange[] | undefined,
): R | { r1: number; c1: number; r2: number; c2: number } {
  const m = mergeAt(merges, range.r1, range.c1);
  const whole =
    m && m.r1 === range.r1 && m.c1 === range.c1 && m.r2 === range.r2 && m.c2 === range.c2;
  return whole ? { r1: m.r1, c1: m.c1, r2: m.r1, c2: m.c1 } : range;
}
