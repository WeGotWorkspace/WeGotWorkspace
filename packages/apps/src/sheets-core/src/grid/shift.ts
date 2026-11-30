import { HEADER_ROW } from "../formula/eval";
import { scan, type Span } from "../formula/tokenize";

/**
 * Shift an id-form formula by (dr, dc) positions, the way a copy or fill moves a
 * formula in Excel:
 * - `prijs@r_x` points at another row by row id. Shifting finds that row's index,
 *   adds dr and takes the row id there. `prijs@$r_x` keeps its row.
 * - `@prijs` is this row and a bare column (`prijs`) the whole column: neither names a
 *   row, so neither needs a row shift. Fill down keeps `@prijs`; fill right makes it
 *   `@aantal`. `@$prijs` locks the column.
 * - Column names shift by dc to the column dc places over (`$prijs` keeps its column).
 * Off the sheet edge becomes `#REF!`, like Excel.
 */
export type ShiftCtx = {
  colRefs: readonly string[];
  rowIds: readonly string[];
  rowIndex: ReadonlyMap<string, number>;
};

const BARE = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;

function quote(ref: string): string {
  return BARE.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`;
}

/** `@prijs`; quoted when the ref is not bare or ends in a digit (`@'q1'`, ycsv-spec §8.2). */
export function hereRef(ref: string, colAbs = false): string {
  const body = BARE.test(ref) && !/\d$/.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`;
  return `@${colAbs ? "$" : ""}${body}`;
}

function isCall(spans: Span[], i: number): boolean {
  for (let j = i + 1; j < spans.length; j += 1) {
    const span = spans[j];
    if (span?.t === "ws") continue;
    return span?.t === "op" && span.v === "(";
  }
  return false;
}

type Parsed = {
  colAbs: boolean;
  col: string;
  row: string | null;
  rowAbs: boolean;
  /** `@prijs`: this row. */
  here?: boolean;
};

function parseIdent(span: Extract<Span, { t: "ident" }>): Parsed | null {
  // An error literal (`#REF!`, `#N/A`) is no reference.
  if (span.v.startsWith("#")) return null;
  if (span.v.startsWith("@")) {
    const colAbs = span.v.startsWith("@$");
    const col = span.v.slice(colAbs ? 2 : 1);
    if (col.includes("@") || (!span.quoted && col.includes("."))) return null;
    return { colAbs, col, row: null, rowAbs: false, here: true };
  }
  if (span.v.includes(".")) return null;
  let v = span.v;
  let colAbs = false;
  if (!span.quoted && v.startsWith("$")) {
    colAbs = true;
    v = v.slice(1);
  }
  if (span.quoted && span.raw.startsWith("$")) colAbs = true;
  const at = v.lastIndexOf("@");
  if (at < 0) return { colAbs, col: v, row: null, rowAbs: false };
  let row = v.slice(at + 1);
  const rowAbs = row.startsWith("$");
  if (rowAbs) row = row.slice(1);
  return { colAbs, col: v.slice(0, at), row, rowAbs };
}

export function shiftFormula(src: string, dr: number, dc: number, ctx: ShiftCtx): string {
  if (!src.startsWith("=") || (dr === 0 && dc === 0)) return src;
  let spans: Span[];
  try {
    spans = scan(src.slice(1));
  } catch {
    return src;
  }
  let out = "=";
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!span) continue;
    if (span.t !== "ident" || isCall(spans, i)) {
      out += span.raw;
      continue;
    }
    const parsed = parseIdent(span);
    const colIdx = parsed ? ctx.colRefs.indexOf(parsed.col) : -1;
    if (!parsed || colIdx < 0) {
      out += span.raw;
      continue;
    }
    let col = parsed.col;
    if (!parsed.colAbs && dc !== 0) {
      const next = ctx.colRefs[colIdx + dc];
      if (next === undefined) {
        out += "#REF!";
        continue;
      }
      col = next;
    }
    let row = parsed.row;
    if (row !== null && !parsed.rowAbs && dr !== 0) {
      // The column names row sits right before the first data row.
      const idx = row === HEADER_ROW ? -1 : ctx.rowIndex.get(row);
      const nextRow = idx === undefined ? undefined : ctx.rowIds[idx + dr];
      if (nextRow === undefined) {
        out += "#REF!";
        continue;
      }
      row = nextRow;
    }
    out += format({ ...parsed, col, row });
  }
  return out;
}

function format(parsed: Parsed): string {
  if (parsed.here) return hereRef(parsed.col, parsed.colAbs);
  const row = parsed.row === null ? "" : `@${parsed.rowAbs ? "$" : ""}${parsed.row}`;
  return `${parsed.colAbs ? "$" : ""}${quote(parsed.col)}${row}`;
}

/** Replace every reference to a deleted column with #REF! (Excel does the same). */
export function dropColumnRefs(src: string, deletedRef: string): string {
  if (!src.startsWith("=")) return src;
  let spans: Span[];
  try {
    spans = scan(src.slice(1));
  } catch {
    return src;
  }
  let changed = false;
  let out = "=";
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!span) continue;
    if (span.t === "ident" && !isCall(spans, i)) {
      const parsed = parseIdent(span);
      if (parsed && parsed.col === deletedRef) {
        out += "#REF!";
        changed = true;
        continue;
      }
    }
    out += span.raw;
  }
  return changed ? out : src;
}

/**
 * Rename a column in an id-form formula: every reference to `from` on sheet `sheetId`
 * becomes `to`, `$` marks and row ids kept. `home` says the formula lives on that sheet,
 * so its unprefixed refs point there; elsewhere only `sheetId!from@…` (and the end of a
 * range that starts there, `sheetId!a@r1:from@r9`) matches.
 */
export function renameColumnRefs(
  src: string,
  rename: { sheetId: string; from: string; to: string; home: boolean },
): string {
  if (!src.startsWith("=") || rename.from === rename.to) return src;
  let spans: Span[];
  try {
    spans = scan(src.slice(1));
  } catch {
    return src;
  }
  let changed = false;
  let out = "=";
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!span) continue;
    if (span.t !== "ident" || span.quotedSheet || isCall(spans, i)) {
      out += span.raw;
      continue;
    }
    const bang = span.quoted ? -1 : span.v.indexOf("!");
    const sheet = bang >= 0 ? span.v.slice(0, bang) : rangeStartSheet(spans, i);
    const onSheet = sheet === null ? rename.home : sheet === rename.sheetId;
    const local =
      bang >= 0 ? { ...span, v: span.v.slice(bang + 1), raw: span.raw.slice(bang + 1) } : span;
    const parsed = onSheet ? parseIdent(local) : null;
    if (!parsed || parsed.col !== rename.from) {
      out += span.raw;
      continue;
    }
    out += `${bang >= 0 ? span.v.slice(0, bang + 1) : ""}${format({ ...parsed, col: rename.to })}`;
    changed = true;
  }
  return changed ? out : src;
}

/** The sheet of a range start right before this ident (`s_x!a@r1:` + `b@r9`), if any. */
function rangeStartSheet(spans: Span[], i: number): string | null {
  let j = i - 1;
  while (j >= 0 && spans[j]?.t === "ws") j -= 1;
  const colon = spans[j];
  if (colon?.t !== "op" || colon.v !== ":") return null;
  j -= 1;
  while (j >= 0 && spans[j]?.t === "ws") j -= 1;
  const left = spans[j];
  if (left?.t !== "ident" || left.quoted) return null;
  const bang = left.v.indexOf("!");
  return bang >= 0 ? left.v.slice(0, bang) : null;
}

/** The previous or next non-blank span is a `:` (the ident is one end of a range). */
function rangeEnd(spans: Span[], i: number): boolean {
  const near = (step: number) => {
    let j = i + step;
    while (j >= 0 && j < spans.length && spans[j]?.t === "ws") j += step;
    const span = spans[j];
    return span?.t === "op" && span.v === ":";
  };
  return near(-1) || near(1);
}

/**
 * Point refs at another row id when a row and the column names row trade places: `prijs@r_1`
 * becomes `prijs@header` (`rowId` to `toRowId`), `$` marks kept, so a formula points at the same
 * cell and a range that started there still does. `literal` may give a single cell (not a
 * range end) something else, such as the empty text of a cell that had no name.
 */
export function retargetRowRefs(
  src: string,
  target: {
    sheetId: string;
    home: boolean;
    rowId: string;
    toRowId: string;
    literal?: (col: string) => string | null;
  },
): string {
  if (!src.startsWith("=") || !src.includes(target.rowId)) return src;
  let spans: Span[];
  try {
    spans = scan(src.slice(1));
  } catch {
    return src;
  }
  let changed = false;
  let out = "=";
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!span) continue;
    if (span.t !== "ident" || span.quotedSheet || isCall(spans, i)) {
      out += span.raw;
      continue;
    }
    const bang = span.quoted ? -1 : span.v.indexOf("!");
    const sheet = bang >= 0 ? span.v.slice(0, bang) : rangeStartSheet(spans, i);
    const onSheet = sheet === null ? target.home : sheet === target.sheetId;
    const local =
      bang >= 0 ? { ...span, v: span.v.slice(bang + 1), raw: span.raw.slice(bang + 1) } : span;
    const parsed = onSheet ? parseIdent(local) : null;
    if (!parsed || parsed.row !== target.rowId) {
      out += span.raw;
      continue;
    }
    changed = true;
    const prefix = bang >= 0 ? span.v.slice(0, bang + 1) : "";
    const literal = rangeEnd(spans, i) ? null : target.literal?.(parsed.col);
    out += literal ?? `${prefix}${format({ ...parsed, row: target.toRowId })}`;
  }
  return changed ? out : src;
}
