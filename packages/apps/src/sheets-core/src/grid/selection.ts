/**
 * Pure selection model for the cell grid. Positions are indexes into the current
 * row/column order; the grid maps them to row ids when it writes. Nothing here
 * depends on which rows are rendered, so a virtualized body can use it as is.
 */
export type Cell = { r: number; c: number };
export type Range = { r1: number; c1: number; r2: number; c2: number };

export type Selection = {
  /** The cell that takes typing; always inside the last range. */
  active: Cell;
  /** The fixed corner of the last range (Shift+click / Shift+arrow extend from here). */
  anchor: Cell;
  /** All ranges; the last one is the one being extended. Cmd/Ctrl+click adds one. */
  ranges: Range[];
};

import { expandToMerges, firstShownRow, mergeAt, type MergeRange } from "../model/merges";
import { cellHidden, drawnRow, nextShown } from "./selection-visible";

/** `merges`: merged ranges (YCSV §3.8). Arrows jump over one, and a selection holds it whole. */
export type Bounds = {
  rows: number;
  cols: number;
  merges?: readonly MergeRange[];
  /** Hidden rows and columns: an arrow step passes over them. */
  hiddenRows?: ReadonlySet<number>;
  hiddenCols?: ReadonlySet<number>;
};

export function clampCell(cell: Cell, bounds: Bounds): Cell {
  return {
    r: Math.max(0, Math.min(bounds.rows - 1, cell.r)),
    c: Math.max(0, Math.min(bounds.cols - 1, cell.c)),
  };
}

export function rangeOf(a: Cell, b: Cell): Range {
  return {
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r, b.r),
    c2: Math.max(a.c, b.c),
  };
}

export function single(cell: Cell): Selection {
  return { active: cell, anchor: cell, ranges: [rangeOf(cell, cell)] };
}

export function inRange(range: Range, r: number, c: number): boolean {
  return r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;
}

export function isSelected(sel: Selection, r: number, c: number): boolean {
  return sel.ranges.some((range) => inRange(range, r, c));
}

export function lastRange(sel: Selection): Range {
  return sel.ranges[sel.ranges.length - 1] ?? rangeOf(sel.active, sel.active);
}

/** Extend the last range from the anchor to `to` (Shift+click, Shift+arrow, drag). */
export function extendTo(sel: Selection, to: Cell): Selection {
  const ranges = sel.ranges.slice(0, -1);
  ranges.push(rangeOf(sel.anchor, to));
  return { active: sel.active, anchor: sel.anchor, ranges };
}

/** Add a new range (Cmd/Ctrl+click). */
export function addRange(sel: Selection, cell: Cell): Selection {
  return { active: cell, anchor: cell, ranges: [...sel.ranges, rangeOf(cell, cell)] };
}

/** The moving corner of the last range: the end opposite the anchor. */
export function focusCorner(sel: Selection): Cell {
  const range = lastRange(sel);
  return {
    r: sel.anchor.r === range.r1 ? range.r2 : range.r1,
    c: sel.anchor.c === range.c1 ? range.c2 : range.c1,
  };
}

export type Dir = "up" | "down" | "left" | "right";

const DELTA: Record<Dir, Cell> = {
  up: { r: -1, c: 0 },
  down: { r: 1, c: 0 },
  left: { r: 0, c: -1 },
  right: { r: 0, c: 1 },
};

export function step(cell: Cell, dir: Dir, bounds: Bounds): Cell {
  const d = DELTA[dir];
  // From inside a merge, leave it: the next cell is past its far edge, not its second row.
  const m = mergeAt(bounds.merges, cell.r, cell.c);
  // A merge whose top row is filtered away is drawn from its first shown row: a sideways step
  // starts there, not on the hidden top row (which would find only hidden cells and stay).
  const shown =
    m && bounds.hiddenRows?.has(cell.r) ? firstShownRow(m, (i) => !!bounds.hiddenRows?.has(i)) : -1;
  const from = m
    ? {
        r: d.r < 0 ? m.r1 : d.r > 0 ? m.r2 : shown >= 0 ? shown : cell.r,
        c: d.c < 0 ? m.c1 : d.c > 0 ? m.c2 : cell.c,
      }
    : cell;
  let next = { r: from.r + d.r, c: from.c + d.c };
  const hidden = (x: Cell) => !!(bounds.hiddenRows?.has(x.r) || bounds.hiddenCols?.has(x.c));
  while (hidden(next)) {
    const after = { r: next.r + d.r, c: next.c + d.c };
    // Only hidden cells lie ahead: stay.
    if (after.r < 0 || after.c < 0 || after.r >= bounds.rows || after.c >= bounds.cols)
      return clampCell(cell, bounds);
    next = after;
  }
  return clampCell(next, bounds);
}

/** The top-left cell of the merge a cell is in; the cell itself otherwise. */
export function mergeAnchor(cell: Cell, merges: readonly MergeRange[] | undefined): Cell {
  const m = mergeAt(merges, cell.r, cell.c);
  return m ? { r: m.r1, c: m.c1 } : cell;
}

/** A selection that never cuts a merge: ranges grow to whole merges, the active cell is a top-left. */
export function snapToMerges(sel: Selection, merges: readonly MergeRange[]): Selection {
  if (merges.length === 0) return sel;
  let changed = false;
  const ranges = sel.ranges.map((range) => {
    const next = expandToMerges(range, merges);
    if (
      next.r1 !== range.r1 ||
      next.c1 !== range.c1 ||
      next.r2 !== range.r2 ||
      next.c2 !== range.c2
    )
      changed = true;
    return next;
  });
  const active = mergeAnchor(sel.active, merges);
  if (active.r !== sel.active.r || active.c !== sel.active.c) changed = true;
  return changed ? { ...sel, active, ranges } : sel;
}

/**
 * Cmd/Ctrl+arrow: Excel's data-edge jump. From a filled cell whose neighbour is
 * filled, go to the last filled cell of that block; otherwise go to the next filled
 * cell, or to the sheet edge when there is none.
 */
export function dataEdge(
  from: Cell,
  dir: Dir,
  bounds: Bounds,
  isEmpty: (r: number, c: number) => boolean,
): Cell {
  // Hidden rows and columns are not on the way: the jump passes over them.
  const next = (cell: Cell) => nextShown(cell, dir, bounds);
  // A merge drawn from a later row (its top row is hidden): leave from the edge cell it is drawn
  // on, as `step` does, but read the value from its top-left cell.
  const m = mergeAt(bounds.merges, from.r, from.c);
  const drawn = m ? drawnRow(from, bounds) : from.r;
  const start =
    m && drawn !== from.r
      ? {
          r: dir === "up" ? m.r1 : dir === "down" ? m.r2 : drawn,
          c: dir === "left" ? m.c1 : dir === "right" ? m.c2 : from.c,
        }
      : from;
  const first = next(start);
  if (!first) return from;
  const fromFilled = !isEmpty(from.r, from.c);
  const nextFilled = !isEmpty(first.r, first.c);
  let cur = first;
  if (fromFilled && nextFilled) {
    for (;;) {
      const n = next(cur);
      if (!n || isEmpty(n.r, n.c)) return cur;
      cur = n;
    }
  }
  for (;;) {
    if (!isEmpty(cur.r, cur.c)) return cur;
    const n = next(cur);
    if (!n) return cur;
    cur = n;
  }
}

/** Plain arrow: collapse to one cell and move. */
export function move(sel: Selection, dir: Dir, bounds: Bounds): Selection {
  return single(step(sel.active, dir, bounds));
}

/** Shift+arrow: move the focus corner, keep the anchor. */
export function extend(sel: Selection, dir: Dir, bounds: Bounds): Selection {
  return extendTo(sel, step(focusCorner(sel), dir, bounds));
}

export function extendToEdge(
  sel: Selection,
  dir: Dir,
  bounds: Bounds,
  isEmpty: (r: number, c: number) => boolean,
): Selection {
  return extendTo(sel, dataEdge(focusCorner(sel), dir, bounds, isEmpty));
}

/**
 * Enter/Tab inside a multi-cell range walk the active cell through the range
 * without losing it (Excel and Sheets both do this).
 */
export function cycleWithin(
  sel: Selection,
  dir: "down" | "up" | "right" | "left",
  bounds: Bounds,
): Selection {
  const range = lastRange(sel);
  // A selected merge is one cell, not a range to walk through.
  const isMerge = bounds.merges?.some(
    (m) => m.r1 === range.r1 && m.c1 === range.c1 && m.r2 === range.r2 && m.c2 === range.c2,
  );
  const multi =
    !isMerge && (range.r1 !== range.r2 || range.c1 !== range.c2 || sel.ranges.length > 1);
  if (!multi) return move(sel, dir, bounds);
  const width = range.c2 - range.c1 + 1;
  const height = range.r2 - range.r1 + 1;
  const total = width * height;
  const vertical = dir === "down" || dir === "up";
  const delta = dir === "down" || dir === "right" ? 1 : -1;
  const at = (idx: number): Cell =>
    vertical
      ? { r: range.r1 + (idx % height), c: range.c1 + Math.floor(idx / height) }
      : { r: range.r1 + Math.floor(idx / width), c: range.c1 + (idx % width) };
  const from = sel.active;
  let idx = vertical
    ? (from.c - range.c1) * height + (from.r - range.r1)
    : (from.r - range.r1) * width + (from.c - range.c1);
  // Skip covered cells (a merge is visited once, on its anchor) and hidden rows and columns.
  for (let i = 0; i < total; i++) {
    idx = (idx + delta + total) % total;
    const cell = at(idx);
    const m = bounds.merges ? mergeAt(bounds.merges, cell.r, cell.c) : undefined;
    if (m && !(m.r1 === cell.r && m.c1 === cell.c)) continue;
    if (cellHidden(cell, bounds)) continue;
    return { ...sel, active: cell };
  }
  // Every cell of the range is hidden: stay put.
  return sel;
}

export function selectAll(bounds: Bounds, active: Cell): Selection {
  return {
    active,
    anchor: { r: 0, c: 0 },
    ranges: [{ r1: 0, c1: 0, r2: bounds.rows - 1, c2: bounds.cols - 1 }],
  };
}

export function selectRows(from: number, to: number, bounds: Bounds, keepActiveCol = 0): Selection {
  const active = { r: from, c: keepActiveCol };
  return {
    active,
    anchor: { r: from, c: 0 },
    ranges: [{ r1: Math.min(from, to), c1: 0, r2: Math.max(from, to), c2: bounds.cols - 1 }],
  };
}

export function selectCols(from: number, to: number, bounds: Bounds, keepActiveRow = 0): Selection {
  const active = { r: keepActiveRow, c: from };
  return {
    active,
    anchor: { r: 0, c: from },
    ranges: [{ r1: 0, c1: Math.min(from, to), r2: bounds.rows - 1, c2: Math.max(from, to) }],
  };
}

export function isWholeRows(range: Range, bounds: Bounds): boolean {
  return range.c1 === 0 && range.c2 === bounds.cols - 1;
}

export function isWholeCols(range: Range, bounds: Bounds): boolean {
  return range.r1 === 0 && range.r2 === bounds.rows - 1;
}

/** Bounding box of every range (for copy of a multi-range that shares rows or columns). */
export function boundingBox(ranges: Range[]): Range {
  return ranges.reduce(
    (acc, r) => ({
      r1: Math.min(acc.r1, r.r1),
      c1: Math.min(acc.c1, r.c1),
      r2: Math.max(acc.r2, r.r2),
      c2: Math.max(acc.c2, r.c2),
    }),
    { r1: Infinity, c1: Infinity, r2: -Infinity, c2: -Infinity },
  );
}

/** Keep a selection inside new bounds after rows/columns go away. */
export function clampSelection(sel: Selection, bounds: Bounds): Selection {
  if (bounds.rows === 0 || bounds.cols === 0) return single({ r: 0, c: 0 });
  const clampRange = (range: Range): Range => {
    const a = clampCell({ r: range.r1, c: range.c1 }, bounds);
    const b = clampCell({ r: range.r2, c: range.c2 }, bounds);
    return rangeOf(a, b);
  };
  // A merge is one cell: the clamped selection always covers whole merges (snapToMerges).
  return snapToMerges(
    {
      active: clampCell(sel.active, bounds),
      anchor: clampCell(sel.anchor, bounds),
      ranges: sel.ranges.map(clampRange),
    },
    bounds.merges ?? [],
  );
}
