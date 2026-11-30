import { HEADER_ROW } from "../formula/eval";
import { scan, type Span } from "../formula/tokenize";

export type ColInfo = { colId: string; ref: string; header?: string };

const BARE_REF = /^[A-Za-z_\u00C0-\u024F][A-Za-z0-9_\u00C0-\u024F]*$/;

function isCall(spans: Span[], index: number): boolean {
  const next = spans[index + 1];
  return next?.t === "op" && next.v === "(";
}

function columnLetterIndex(label: string): number | null {
  if (!/^[A-Z]+$/.test(label)) return null;
  let n = 0;
  for (const char of label) n = n * 26 + (char.charCodeAt(0) - 64);
  return n - 1;
}

function idRef(ref: string, rowId: string): string {
  return BARE_REF.test(ref) ? `${ref}@${rowId}` : `${quoteRef(ref)}@${rowId}`;
}

function rowRef(col: ColInfo, rowNumber: number, rowIds: string[]): string {
  if (!col.ref || rowNumber > rowIds.length) return "#REF!";
  // Row 0 is the column names row (§7.1).
  if (rowNumber === 0) return idRef(col.ref, HEADER_ROW);
  const rowId = rowIds[rowNumber - 1];
  if (!rowId) return "#REF!";
  return idRef(col.ref, rowId);
}

function matchLabel(
  ident: string,
  cols: ColInfo[],
  rowIds: string[],
  labelOf: (col: ColInfo) => string,
): string | null {
  const ranked = cols
    .map((col, index) => ({ col, index, label: labelOf(col) }))
    .sort((a, b) => b.label.length - a.label.length);
  const lower = ident.toLowerCase();
  for (const item of ranked) {
    // §4.4 H3: refs compare case-insensitively; the column's own spelling is written.
    if (!item.label || !lower.startsWith(item.label.toLowerCase())) continue;
    const rest = ident.slice(item.label.length);
    if (!/^\d+$/.test(rest)) continue;
    return rowRef(item.col, Number(rest), rowIds);
  }
  return null;
}

function positionalRef(ident: string, cols: ColInfo[], rowIds: string[]): string | null {
  const match = /^([A-Z]+)(\d+)$/.exec(ident);
  if (!match) return null;
  const index = columnLetterIndex(match[1] ?? "");
  const rowNumber = Number(match[2]);
  if (index === null || index >= cols.length) return "#REF!";
  const col = cols[index];
  if (!col) return "#REF!";
  return rowRef(col, rowNumber, rowIds);
}

function quoteRef(ref: string): string {
  return `'${ref.replaceAll("'", "''")}'`;
}

export function refsThatMustBeQuoted(refs: string[]): Set<string> {
  const present = refs.filter((ref) => ref !== "");
  const quoted = new Set<string>();
  for (const ref of present) {
    // §4.4 H2: bare only when an identifier that does not end in a digit (`kw1` → `'kw1'3`).
    if (!BARE_REF.test(ref) || /\d$/.test(ref)) {
      quoted.add(ref);
      continue;
    }
    for (const other of present) {
      if (other.length <= ref.length || !other.startsWith(ref)) continue;
      if (/^\d+$/.test(other.slice(ref.length))) quoted.add(ref);
    }
  }
  return quoted;
}

function rewrite(
  src: string,
  mapIdent: (span: Extract<Span, { t: "ident" }>, call: boolean) => string,
): string {
  if (!src.startsWith("=")) return src;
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
    if (span.t !== "ident") {
      out += span.raw;
      continue;
    }
    out += mapIdent(span, isCall(spans, i));
  }
  return out;
}

type Marks = { colAbs: boolean; rowAbs: boolean; plain: string };

/** Splits `$` marks off a file-form ident: `$prijs$3` → prijs3 with both marks. */
function splitFileMarks(v: string): Marks {
  const colAbs = v.startsWith("$");
  let body = colAbs ? v.slice(1) : v;
  const row = /^(.*)\$(\d+)$/.exec(body);
  const rowAbs = row !== null;
  if (row) body = `${row[1]}${row[2]}`;
  return { colAbs, rowAbs, plain: body };
}

/** Puts `$` marks back on an id-form result (`prijs@r_x` → `$prijs@$r_x`). */
function withIdMarks(result: string, marks: Marks): string {
  if (!marks.colAbs && !marks.rowAbs) return result;
  if (result === "#REF!") return result;
  const at = result.lastIndexOf("@");
  if (at < 0) return marks.colAbs ? `$${result}` : result;
  return `${marks.colAbs ? "$" : ""}${result.slice(0, at)}@${marks.rowAbs ? "$" : ""}${result.slice(at + 1)}`;
}

/**
 * `prijs:prijs` → `prijs`: readers accept the long form of a whole column, writers write the
 * bare ref (ycsv-spec §8.3). Only when both ends are the same column of this sheet.
 */
export function collapseColumnRanges(src: string, isColumn: (ref: string) => boolean): string {
  if (!src.startsWith("=") || !src.includes(":")) return src;
  let spans: Span[];
  try {
    spans = scan(src.slice(1));
  } catch {
    return src;
  }
  const plain = (span: Span | undefined): string | null => {
    if (span?.t !== "ident" || span.quotedSheet || span.v.includes("@") || span.v.includes("."))
      return null;
    // `'2024'0:'2024'1` are two cells of a column, not the whole column twice.
    if (span.suffix) return null;
    return span.v.replaceAll("$", "");
  };
  let out = "=";
  let changed = false;
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i] as Span;
    const left = plain(span);
    const colon = spans[i + 1];
    if (
      left !== null &&
      !left.includes("!") &&
      isColumn(left) &&
      colon?.t === "op" &&
      colon.v === ":" &&
      plain(spans[i + 2]) === left &&
      !isCall(spans, i + 2)
    ) {
      out += span.raw;
      i += 2;
      changed = true;
      continue;
    }
    out += span.raw;
  }
  return changed ? out : src;
}

export function toIdForm(
  src: string,
  cols: ColInfo[],
  rowIds: string[],
  rowIndex?: ReadonlyMap<string, number>,
): string {
  void rowIndex;
  // §4.4 H3: a ref finds its column whatever its case; the id form keeps the column's spelling.
  const byLower = new Map<string, string>();
  for (const col of cols) if (col.ref) byLower.set(col.ref.toLowerCase(), col.ref);
  const canon = (name: string) => byLower.get(name.toLowerCase());
  const short = collapseColumnRanges(src, (ref) => canon(ref) !== undefined);
  return rewrite(short, (span, call) => {
    if (call) return span.raw;
    if (span.quoted) {
      const name = canon(span.v) ?? span.v;
      const suffix = span.suffix ?? "";
      if (!/^\d+$/.test(suffix)) return name === span.v ? span.raw : quoteRef(name) + suffix;
      const rowNumber = Number(suffix);
      if (rowNumber > rowIds.length) return "#REF!";
      return `${quoteRef(name)}@${rowNumber === 0 ? HEADER_ROW : rowIds[rowNumber - 1]}`;
    }
    if (span.v.includes(".")) return span.raw;
    if (span.v.includes("@")) {
      // `@prijs` / `@$prijs` (this row): the name after the marks, in its own spelling.
      const here = /^@(\$?)(.+)$/.exec(span.v);
      const name = here ? canon(here[2] as string) : undefined;
      return here && name ? `@${here[1]}${name}` : span.raw;
    }
    const marks = splitFileMarks(span.v);
    const v = marks.plain;
    // Digits inside the column name are not a row suffix. q1 is the column.
    const column = canon(v);
    if (column !== undefined)
      return column === v ? span.raw : `${marks.colAbs ? "$" : ""}${column}`;
    if (!/\d/.test(v)) return span.raw;
    const byRef = matchLabel(v, cols, rowIds, (col) => col.ref);
    if (byRef) return withIdMarks(byRef, marks);
    const byHeader = matchLabel(v, cols, rowIds, (col) =>
      col.header && col.header !== col.ref ? col.header : "",
    );
    if (byHeader) return withIdMarks(byHeader, marks);
    const positional = positionalRef(v, cols, rowIds);
    return positional ? withIdMarks(positional, marks) : span.raw;
  });
}

export function toFileForm(
  src: string,
  cols: ColInfo[],
  rowIds: string[],
  rowIndex?: ReadonlyMap<string, number>,
  mustQuote?: ReadonlySet<string>,
): string {
  const quoted = mustQuote ?? refsThatMustBeQuoted(cols.map((col) => col.ref));
  return rewrite(src, (span, call) => {
    if (call) return span.raw;
    // `@prijs` (this row) has no row id: the same text in both forms.
    if (span.v.startsWith("@")) return span.raw;
    const at = span.v.lastIndexOf("@");
    if (at < 0) return span.raw;
    let ref = span.v.slice(0, at);
    let rowId = span.v.slice(at + 1);
    const colAbs = ref.startsWith("$");
    const rowAbs = rowId.startsWith("$");
    if (colAbs) ref = ref.slice(1);
    if (rowAbs) rowId = rowId.slice(1);
    const idx = rowId === HEADER_ROW ? -1 : rowIndex ? rowIndex.get(rowId) : rowIds.indexOf(rowId);
    if (idx === undefined || (idx < 0 && rowId !== HEADER_ROW)) return "#REF!";
    const emitted = quoted.has(ref) ? quoteRef(ref) : ref;
    return `${colAbs ? "$" : ""}${emitted}${rowAbs ? "$" : ""}${idx + 1}`;
  });
}
