// Import helpers: merged cells (ycsv-spec §3.8) and unique refs.
import { colIndex } from "./a1";

export function quoteAddr(ref: string, quoted: ReadonlySet<string>): string {
  return quoted.has(ref) ? `'${ref.replaceAll("'", "''")}'` : ref;
}

const RANGE = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/;
/** Last column (XFD) and last row of a sheet: a merge reaching them spans the whole row/column. */
const MAX_COL = 16383;
const MAX_ROW = 1048575;

/**
 * The used area grown to the far corner of every merge that starts inside it: the source keeps
 * only the top-left value of a merge, so its other cells are empty and would be trimmed away.
 */
export function growForMerges(
  ranges: readonly string[],
  height: number,
  width: number,
  budget = Infinity,
): { height: number; width: number } {
  let h = height;
  let w = width;
  for (const range of ranges) {
    const m = RANGE.exec(range);
    if (!m) continue;
    const c1 = colIndex(m[1] as string);
    const r1 = Number(m[2]) - 1;
    if (r1 < 0 || r1 >= height || c1 < 0 || c1 >= width) continue;
    const c2 = colIndex(m[3] as string);
    const r2 = Number(m[4]) - 1;
    // A whole-row or whole-column merge is not grown for: it is reported as split.
    if (c2 >= MAX_COL || r2 >= MAX_ROW) continue;
    const nh = Math.max(h, r2 + 1);
    const nw = Math.max(w, c2 + 1);
    if (nh * nw > budget) continue;
    h = nh;
    w = nw;
  }
  return { height: h, width: w };
}

type MergeInput = {
  sheetName: string;
  /** The source's merged ranges, as A1 (`B2:C3`). */
  ranges: readonly string[];
  /** Data rows (mutated: values under a merge are cleared). */
  rows: string[][];
  /** Header rows above the data. */
  offset: number;
  width: number;
  refs: readonly string[];
  quoted: ReadonlySet<string>;
  lost: (what: string) => void;
};

/**
 * A merge touching the column names row or reaching outside the data is split (the value stays
 * in its first cell). Under a kept merge only the top-left value exists: the others are cleared.
 * Returns the kept merges as file addresses.
 */
export function importMerges(input: MergeInput): string[] {
  const { sheetName, ranges, rows, offset, width, refs, quoted, lost } = input;
  const kept: string[] = [];
  const split: string[] = [];
  const outside: string[] = [];
  for (const range of ranges) {
    const m = RANGE.exec(range);
    const c1 = m ? colIndex(m[1] as string) : -1;
    const c2 = m ? colIndex(m[3] as string) : -1;
    const r1 = m ? Number(m[2]) - 1 - offset : -1;
    const r2 = m ? Number(m[4]) - 1 - offset : -1;
    if (!m || r1 < 0 || c1 < 0) {
      split.push(range);
      continue;
    }
    if (r2 >= rows.length || c2 >= width) {
      outside.push(range);
      continue;
    }
    let dropped = false;
    for (let r = r1; r <= r2; r += 1)
      for (let c = c1; c <= c2; c += 1)
        if ((r !== r1 || c !== c1) && rows[r]?.[c]) {
          (rows[r] as string[])[c] = "";
          dropped = true;
        }
    if (dropped) lost(`Values under a merged cell were dropped (${sheetName}: ${range})`);
    kept.push(
      `${quoteAddr(refs[c1] as string, quoted)}${r1 + 1}:${quoteAddr(refs[c2] as string, quoted)}${r2 + 1}`,
    );
  }
  if (split.length)
    lost(
      `Merged cells in the column names row were split; the value stays in the first cell (${sheetName}: ${split.slice(0, 5).join(", ")}${split.length > 5 ? ", …" : ""})`,
    );
  if (outside.length)
    lost(
      `Merged cells outside the used area were split; the value stays in the first cell (${sheetName}: ${outside.slice(0, 5).join(", ")}${outside.length > 5 ? ", …" : ""})`,
    );
  return kept;
}

/** A ref that is not in `taken` yet (case-insensitive); takes it. */
export function uniqueRef(base: string, taken: Set<string>): string {
  let ref = base;
  for (let k = 2; taken.has(ref.toLowerCase()); k += 1) ref = `${base} ${k}`;
  taken.add(ref.toLowerCase());
  return ref;
}
