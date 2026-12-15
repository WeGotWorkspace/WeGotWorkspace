/**
 * Keyboard targets that respect hidden rows and columns (personal filter, Hide rows, Hide columns).
 * A merge whose top row is hidden still counts as shown while any row it covers is shown: it is
 * drawn from its first shown row (`firstShownRow`), and its value lives on its top-left cell.
 */
import { firstShownRow, mergeAt, type MergeRange } from "../model/merges";
import type { Bounds, Cell, Dir } from "./selection";

const STEP: Record<Dir, Cell> = {
  up: { r: -1, c: 0 },
  down: { r: 1, c: 0 },
  left: { r: 0, c: -1 },
  right: { r: 0, c: 1 },
};

/** True when nothing of the cell is on screen. */
export function cellHidden(cell: Cell, bounds: Bounds): boolean {
  if (bounds.hiddenCols?.has(cell.c)) return true;
  if (!bounds.hiddenRows?.has(cell.r)) return false;
  const m = mergeAt(bounds.merges, cell.r, cell.c);
  // The top-left cell of a merge that shows on a later row is still reachable.
  return !(m && m.r1 === cell.r && m.c1 === cell.c && shownRow(m, bounds) >= 0);
}

function shownRow(m: MergeRange, bounds: Bounds): number {
  return firstShownRow(m, (i) => !!bounds.hiddenRows?.has(i));
}

/** The row a cell is drawn on: a merge whose top row is hidden is drawn from its first shown row. */
export function drawnRow(cell: Cell, bounds: Bounds): number {
  if (!bounds.hiddenRows?.has(cell.r)) return cell.r;
  const m = mergeAt(bounds.merges, cell.r, cell.c);
  const shown = m ? shownRow(m, bounds) : -1;
  return shown >= 0 ? shown : cell.r;
}

/** The first cell past `cell` in `dir` that is on screen, or null when none is left. */
export function nextShown(cell: Cell, dir: Dir, bounds: Bounds): Cell | null {
  const d = STEP[dir];
  let next = { r: cell.r + d.r, c: cell.c + d.c };
  while (next.r >= 0 && next.c >= 0 && next.r < bounds.rows && next.c < bounds.cols) {
    if (!cellHidden(next, bounds)) return next;
    next = { r: next.r + d.r, c: next.c + d.c };
  }
  return null;
}

/** Row `r` when shown, else the nearest shown row towards `prefer` first, then the other way. */
export function nearestShownRow(r: number, prefer: 1 | -1, bounds: Bounds): number {
  const shown = (i: number) => i >= 0 && i < bounds.rows && !bounds.hiddenRows?.has(i);
  for (const sign of [prefer, -prefer]) {
    for (let i = r; i >= 0 && i < bounds.rows; i += sign) if (shown(i)) return i;
  }
  return r;
}

export function nearestShownCol(c: number, prefer: 1 | -1, bounds: Bounds): number {
  const shown = (i: number) => i >= 0 && i < bounds.cols && !bounds.hiddenCols?.has(i);
  for (const sign of [prefer, -prefer]) {
    for (let i = c; i >= 0 && i < bounds.cols; i += sign) if (shown(i)) return i;
  }
  return c;
}

/** Home / End (`mod`: Ctrl+Home / Ctrl+End): the edge cell, on shown rows and columns. */
export function homeEndTarget(
  key: "Home" | "End",
  mod: boolean,
  active: Cell,
  bounds: Bounds,
): Cell {
  const home = key === "Home";
  const c = nearestShownCol(home ? 0 : bounds.cols - 1, home ? 1 : -1, bounds);
  if (!mod) return { r: drawnRow(active, bounds), c };
  return { r: nearestShownRow(home ? 0 : bounds.rows - 1, home ? 1 : -1, bounds), c };
}

/** PageUp / PageDown by `pageRows` rows, landing on the nearest shown row. */
export function pageTarget(active: Cell, delta: number, bounds: Bounds): Cell {
  const r = Math.max(0, Math.min(bounds.rows - 1, drawnRow(active, bounds) + delta));
  return { r: nearestShownRow(r, delta < 0 ? -1 : 1, bounds), c: active.c };
}
