// Which cell gets which value in a fill drag, with merged cells read as one cell.
import { fillSeries } from "./fill";
import { mergeAt, type MergeRange } from "../model/merges";
import type { Range } from "./selection";
import { shiftFormula, type ShiftCtx } from "./shift";

export type FillWrite = { r: number; c: number; value: string };

/**
 * A drag of `src` over `target` (one axis, past one edge). A merge in the source is one entry
 * along the axis, however many rows or columns it spans, and the series continues past the far
 * edge of the source (so a merged date or `Item 1` goes 1, 2, … in the cells after the merge).
 * `raw(r, c)` reads a cell; a covered one reads as its merge's top-left value.
 */
export function planFill(
  src: Range,
  target: Range,
  increment: boolean,
  merges: readonly MergeRange[] | undefined,
  raw: (r: number, c: number) => string,
  ctx: ShiftCtx,
): FillWrite[] {
  const writes: FillWrite[] = [];
  const read = (r: number, c: number) => {
    const m = mergeAt(merges, r, c);
    return m ? raw(m.r1, m.c1) : raw(r, c);
  };
  const vertical = target.r2 > src.r2 || target.r1 < src.r1;
  if (!vertical && !(target.c2 > src.c2 || target.c1 < src.c1)) return writes;
  const forward = vertical ? target.r2 > src.r2 : target.c2 > src.c2;
  const k = vertical
    ? forward
      ? target.r2 - src.r2
      : src.r1 - target.r1
    : forward
      ? target.c2 - src.c2
      : src.c1 - target.c1;
  const lines = vertical ? [src.c1, src.c2] : [src.r1, src.r2];
  const lo = vertical ? src.r1 : src.c1;
  const hi = vertical ? src.r2 : src.c2;
  for (let line = lines[0] as number; line <= (lines[1] as number); line += 1) {
    const cellAt = (i: number) => (vertical ? { r: i, c: line } : { r: line, c: i });
    // One entry per cell along the axis; a merge counts once, at its first row or column.
    const source: string[] = [];
    for (let i = lo; i <= hi; i += 1) {
      const cell = cellAt(i);
      const m = mergeAt(merges, cell.r, cell.c);
      const first = m ? Math.max(vertical ? m.r1 : m.c1, lo) : i;
      if (i === first) source.push(read(cell.r, cell.c));
    }
    const positions = Array.from({ length: k }, (_, i) => (forward ? source.length + i : -1 - i));
    const out = fillSeries(
      source,
      positions,
      (f, steps) => (vertical ? shiftFormula(f, steps, 0, ctx) : shiftFormula(f, 0, steps, ctx)),
      { increment },
    );
    out.forEach((value, i) => {
      const at = forward ? hi + 1 + i : lo - 1 - i;
      writes.push({ ...cellAt(at), value });
    });
  }
  return writes;
}

/**
 * Cmd/Ctrl+D and +R: the first row (or column) of `range`, or the one before a single-row
 * range, copied over the rest. A covered cell is copied as its merge's top-left value. Null
 * when there is no row or column to copy from.
 */
export function planFillCopy(
  range: Range,
  axis: "down" | "right",
  merges: readonly MergeRange[] | undefined,
  raw: (r: number, c: number) => string,
  ctx: ShiftCtx,
): FillWrite[] | null {
  const read = (r: number, c: number) => {
    const m = mergeAt(merges, r, c);
    return m ? raw(m.r1, m.c1) : raw(r, c);
  };
  const writes: FillWrite[] = [];
  if (axis === "down") {
    const from = range.r1 === range.r2 ? range.r1 - 1 : range.r1;
    if (from < 0) return null;
    for (let r = from + 1; r <= range.r2; r += 1)
      for (let c = range.c1; c <= range.c2; c += 1)
        writes.push({ r, c, value: shiftFormula(read(from, c), r - from, 0, ctx) });
  } else {
    const from = range.c1 === range.c2 ? range.c1 - 1 : range.c1;
    if (from < 0) return null;
    for (let r = range.r1; r <= range.r2; r += 1)
      for (let c = from + 1; c <= range.c2; c += 1)
        writes.push({ r, c, value: shiftFormula(read(r, from), 0, c - from, ctx) });
  }
  return writes;
}
