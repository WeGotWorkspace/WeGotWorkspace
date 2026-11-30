import { ERROR_LITERALS, scan, type Span } from "../formula/tokenize";

/**
 * Formulas between Excel's A1 notation and YCSV (ycsv-spec Appendix C, spike 11).
 *
 * Rows: with a header, A1 row 1 is the header and A1 row n is YCSV data row n − 1; without
 * a header the numbers are the same (§7.1, §7.2). Columns: A1 letters ↔ column refs.
 *
 * Import goes A1 → file form (`prijs3`, `blad!prijs3`, `prijs`), which the normal file
 * loader turns into id form. Export goes from the doc's id form (`prijs@r_x`, `s_x!a@r_y`,
 * `@prijs`, bare `prijs`) straight to A1, so it needs no second parse.
 */

export type Issue = { kind: "lost" | "degraded"; what: string };

export function colLetters(index: number): string {
  let s = "";
  let n = index;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BARE_SHEET = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;
const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** An Excel sheet name in a formula: quoted unless it is a plain word. */
export function excelSheetPrefix(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !/^[A-Z]{1,3}\d+$/.test(name)
    ? `${name}!`
    : `${quote(name)}!`;
}

// ------------------------------------------------------------------ import: A1 → file form

export type ImportSheet = {
  /** Excel sheet name (matched case-insensitively). */
  name: string;
  /** YCSV sheet ref. */
  ref: string;
  /** Column refs by position. */
  refs: string[];
  header: boolean;
  /** Data rows (the header not counted). */
  rows: number;
  /** Refs that must be written quoted (not an identifier, or a prefix + digits clash). */
  quoted: ReadonlySet<string>;
};

export type ImportContext = {
  sheets: ImportSheet[];
  self: number;
  /** Excel defined name (lower case) → YCSV text that replaces it. */
  names: ReadonlyMap<string, string>;
  /** A1 row of the cell that holds the formula (for `[@col]`). */
  row: number;
  /** Column refs of a structured table header, for `[@col]` (lower case → ref). */
  tableColumns?: ReadonlyMap<string, string>;
};

const SHEET_PFX = String.raw`(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{N}_.]*))!`;
const CELL = String.raw`(\$?)([A-Z]{1,3})(\$?)(\d+)`;
const A1_TOKEN = new RegExp(
  [
    String.raw`("(?:[^"]|"")*")|`, // 1 string
    String.raw`(#(?:REF!|N\/A|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!|SPILL!|CALC!))|`, // 2 error
    `(?:${SHEET_PFX})?`, // 3, 4 sheet prefix (optional, applies to the next ref)
    "(?:",
    `${CELL}(?::${CELL})?(?![\\p{L}\\p{N}_(])`, // 5-8 cell, 9-12 range end
    String.raw`|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\p{L}\p{N}_(])`, // 13-16 column range
    String.raw`|(\$?\d+):(\$?\d+)(?![\p{L}\p{N}_.])`, // 17, 18 row range
    String.raw`|([\p{L}_][\p{L}\p{N}_.]*)?\[@(?:\[([^\]]+)\]|([^\][]+))\]`, // 19-21 [@col]
    String.raw`|(\[)`, // 22 other structured reference
    String.raw`|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)`, // 23 number
    String.raw`|([\p{L}_][\p{L}\p{N}_.]*)(?=\s*\()`, // 24 function
    String.raw`|([\p{L}_][\p{L}\p{N}_.]*)`, // 25 name
    String.raw`|(@)`, // 26 implicit intersection
    ")",
  ].join(""),
  "gu",
);

function emitImportRef(
  sheet: ImportSheet,
  ref: string,
  colAbs: string,
  rowAbs: string,
  row?: number,
) {
  const quoted = sheet.quoted.has(ref);
  const name = quoted ? quote(ref) : ref;
  // `$` marks only on bare refs: the tokenizer does not read `$'x y'$3`.
  return `${quoted ? "" : colAbs}${name}${row === undefined ? "" : `${quoted ? "" : rowAbs}${row}`}`;
}

/**
 * An Excel formula body (no leading `=`) → a YCSV file-form body. `fallback` is true when
 * the formula cannot be kept (the caller keeps the cached value instead).
 */
export function a1ToFileForm(
  formula: string,
  ctx: ImportContext,
): { text: string; issues: Issue[]; fallback: boolean } {
  const issues: Issue[] = [];
  let fallback = false;
  let out = "";
  let last = 0;
  const self = ctx.sheets[ctx.self] as ImportSheet;
  const sheetPrefix = (target: number) =>
    target === ctx.self
      ? ""
      : `${BARE_SHEET.test(ctx.sheets[target]!.ref) ? ctx.sheets[target]!.ref : quote(ctx.sheets[target]!.ref)}!`;
  const lost = (what: string) => {
    issues.push({ kind: "lost", what });
    return "#REF!";
  };
  for (const m of formula.replace(/_xlfn\.(_xlws\.)?/g, "").matchAll(A1_TOKEN)) {
    const src = m.input;
    out += src.slice(last, m.index);
    last = (m.index ?? 0) + m[0].length;
    const g = m;
    if (g[1] !== undefined) {
      out += m[0];
      continue;
    }
    if (g[2] !== undefined) {
      // An error literal (`=#N/A`): ours where the grammar knows it, else the value is kept.
      if (!ERROR_LITERALS.includes(g[2].toUpperCase())) {
        issues.push({ kind: "lost", what: `the error value ${g[2]} inside a formula` });
        fallback = true;
      }
      out += m[0];
      continue;
    }
    let target = ctx.self;
    if (g[3] !== undefined || g[4] !== undefined) {
      const name = g[3] !== undefined ? g[3].replaceAll("''", "'") : (g[4] as string);
      const idx = ctx.sheets.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
      if (idx < 0) {
        out += lost(`a reference to sheet “${name}”, which is not in the file`);
        continue;
      }
      target = idx;
    }
    const sheet = ctx.sheets[target] as ImportSheet;
    const offset = sheet.header ? 1 : 0;
    if (g[6] !== undefined) {
      // A cell or a rectangular range.
      const c1 = colIndex(g[6]);
      const r1 = Number(g[8]) - offset;
      const ref1 = sheet.refs[c1];
      if (g[10] === undefined) {
        if (ref1 === undefined) out += lost(`a reference to column ${g[6]}, past the last column`);
        else if (r1 < 1)
          out += lost(sheet.header ? "a reference to the header row" : "a reference to row 0");
        else if (r1 > sheet.rows) out += lost(`a reference to ${g[6]}${g[8]}, below the last row`);
        else out += sheetPrefix(target) + emitImportRef(sheet, ref1, g[5] ?? "", g[7] ?? "", r1);
        continue;
      }
      const c2 = colIndex(g[10]);
      const ref2 = sheet.refs[c2];
      let start = r1;
      let end = Number(g[12]) - offset;
      if (ref1 === undefined || ref2 === undefined) {
        out += lost(`a range past the last column (${m[0]})`);
        continue;
      }
      if (start < 1) start = 1; // a range that starts on the header starts on the first row
      if (end > sheet.rows) end = sheet.rows; // templates often reach past the data
      if (end < start) {
        out += lost(`the range ${m[0]}, which holds no data rows`);
        continue;
      }
      if (start === 1 && end === sheet.rows && sheet.rows > 0) {
        // Every data row: the whole column (spec §8.3), so new rows count too.
        out +=
          sheetPrefix(target) +
          (c1 === c2
            ? emitImportRef(sheet, ref1, "", "")
            : `${emitImportRef(sheet, ref1, "", "")}:${emitImportRef(sheet, ref2, "", "")}`);
        continue;
      }
      out += `${sheetPrefix(target)}${emitImportRef(sheet, ref1, g[5] ?? "", g[7] ?? "", start)}:${emitImportRef(sheet, ref2, g[9] ?? "", g[11] ?? "", end)}`;
      continue;
    }
    if (g[14] !== undefined) {
      const a = sheet.refs[colIndex(g[14])];
      const b = sheet.refs[colIndex(g[16] as string)];
      if (a === undefined || b === undefined) {
        out += lost(`a column range past the last column (${m[0]})`);
        continue;
      }
      out +=
        sheetPrefix(target) +
        (a === b
          ? emitImportRef(sheet, a, "", "")
          : `${emitImportRef(sheet, a, "", "")}:${emitImportRef(sheet, b, "", "")}`);
      continue;
    }
    if (g[17] !== undefined) {
      out += lost(`the row range ${m[0]}`);
      fallback = true;
      continue;
    }
    if (g[20] !== undefined || g[21] !== undefined) {
      // `[@col]`, `Table[@col]`: this row (Appendix C).
      const header = (g[20] ?? g[21] ?? "").trim().toLowerCase();
      const ref =
        ctx.tableColumns?.get(header) ??
        self.refs.find((r) => r.toLowerCase() === header) ??
        undefined;
      if (!ref) {
        issues.push({ kind: "lost", what: `the table reference ${m[0]}` });
        fallback = true;
        out += m[0];
        continue;
      }
      out += `@${self.quoted.has(ref) ? quote(ref) : ref}`;
      continue;
    }
    if (g[22] !== undefined) {
      issues.push({ kind: "lost", what: "a structured table reference" });
      fallback = true;
      out += m[0];
      continue;
    }
    if (g[23] !== undefined) {
      out += m[0];
      continue;
    }
    if (g[24] !== undefined) {
      if (g[24] === "__xludf.DUMMYFUNCTION") {
        issues.push({ kind: "lost", what: "a Google Sheets-only function" });
        fallback = true;
      }
      out += g[24].toUpperCase();
      continue;
    }
    if (g[25] !== undefined) {
      const upper = g[25].toUpperCase();
      const def = ctx.names.get(g[25].toLowerCase());
      if (def !== undefined) out += def;
      else if (upper === "TRUE" || upper === "FALSE") out += upper;
      else {
        issues.push({ kind: "lost", what: `the unknown name ${g[25]}` });
        out += g[25];
      }
      continue;
    }
    if (g[26] !== undefined) {
      // Implicit intersection (`=@A1:A10`): no YCSV meaning (Appendix C).
      issues.push({ kind: "lost", what: "Excel's implicit intersection (@)" });
      fallback = true;
      continue;
    }
    out += m[0];
  }
  out += formula.replace(/_xlfn\.(_xlws\.)?/g, "").slice(last);
  return { text: out, issues, fallback };
}

/** ODS (OpenFormula) → Excel A1: `[.A1]`, `[$Blad.A1:.B2]`, `;` between arguments. */
export function openFormulaToA1(formula: string): string {
  let body = formula.replace(/^of:=?/, "");
  body = body
    .replace(
      /\[\$?'?((?:[^\].']|'')+?)'?\.(\$?[A-Z]+\$?\d*):\.(\$?[A-Z]+\$?\d*)\]/g,
      (_, sh: string, a: string, b: string) =>
        `${excelSheetPrefix(sh.replaceAll("''", "'"))}${a}:${b}`,
    )
    .replace(
      /\[\$?'?((?:[^\].']|'')+?)'?\.(\$?[A-Z]+\$?\d+)\]/g,
      (_, sh: string, a: string) => `${excelSheetPrefix(sh.replaceAll("''", "'"))}${a}`,
    )
    .replace(/\[\.(\$?[A-Z]+\$?\d*):\.(\$?[A-Z]+\$?\d*)\]/g, "$1:$2")
    .replace(/\[\.(\$?[A-Z]+\$?\d+)\]/g, "$1");
  // `;` separates arguments outside strings.
  return body.replace(/("(?:[^"]|"")*")|;/g, (m, str: string | undefined) => str ?? ",");
}

// ------------------------------------------------------------------ export: id form → A1

export type ExportSheet = {
  sheetId: string;
  /** Excel sheet name as written (already unique and valid). */
  excelName: string;
  /** Column ref → 0-based position. */
  colIndex: ReadonlyMap<string, number>;
  /** Row id → 0-based data row. */
  rowIndex: ReadonlyMap<string, number>;
  rows: number;
  header: boolean;
};

export type ExportContext = {
  sheets: ReadonlyMap<string, ExportSheet>;
  self: ExportSheet;
  /** 0-based data row of the cell that holds the formula. */
  row: number;
  /** A def name → its A1 text (a constant inlined), or undefined. */
  def: (path: string) => string | undefined;
};

type Ident = Extract<Span, { t: "ident" }>;

function nextSolid(spans: Span[], i: number, step: 1 | -1): number {
  let j = i + step;
  while (spans[j]?.t === "ws") j += step;
  return j;
}

function isCall(spans: Span[], i: number): boolean {
  const next = spans[nextSolid(spans, i, 1)];
  return next?.t === "op" && next.v === "(";
}

type Parsed = {
  sheetId?: string;
  here: boolean;
  colAbs: boolean;
  ref: string;
  rowAbs: boolean;
  rowId?: string;
  dotted: boolean;
};

function parseIdent(span: Ident): Parsed {
  let v = span.v;
  let sheetId: string | undefined;
  const bang = v.indexOf("!");
  if (bang >= 0 && !span.quoted) {
    sheetId = v.slice(0, bang);
    v = v.slice(bang + 1);
  }
  if (span.quoted) {
    const suffix = span.suffix ?? "";
    const at = suffix.startsWith("@") ? suffix.slice(1) : undefined;
    return {
      sheetId,
      here: false,
      colAbs: false,
      ref: span.v,
      rowAbs: at?.startsWith("$") ?? false,
      rowId: at?.replace(/^\$/, ""),
      dotted: false,
    };
  }
  const here = v.startsWith("@");
  if (here) v = v.slice(1);
  const colAbs = v.startsWith("$");
  if (colAbs) v = v.slice(1);
  let rowId: string | undefined;
  let rowAbs = false;
  const at = v.indexOf("@");
  if (at >= 0) {
    rowId = v.slice(at + 1);
    v = v.slice(0, at);
    rowAbs = rowId.startsWith("$");
    if (rowAbs) rowId = rowId.slice(1);
  }
  return { sheetId, here, colAbs, ref: v, rowAbs, rowId, dotted: v.includes(".") };
}

/** A1 row of a data row. */
const a1Row = (sheet: ExportSheet, row: number) => row + 1 + (sheet.header ? 1 : 0);

function wholeColumn(sheet: ExportSheet, from: number, to: number): string {
  const first = a1Row(sheet, 0);
  const lastRow = a1Row(sheet, Math.max(0, sheet.rows - 1));
  return `${colLetters(from)}${first}:${colLetters(to)}${lastRow}`;
}

/** Excel needs `_xlfn.` on functions newer than 2007, or it shows #NAME?. */
const XLFN = new Set([
  "XLOOKUP",
  "XMATCH",
  "TEXTJOIN",
  "CONCAT",
  "IFS",
  "SWITCH",
  "MAXIFS",
  "MINIFS",
  "UNIQUE",
  "SORT",
  "SORTBY",
  "FILTER",
  "SEQUENCE",
  "LET",
  "IFNA",
  "DAYS",
  "ISOWEEKNUM",
]);
const XLWS = new Set(["FILTER", "SORT"]);

/** An id-form formula (with `=`) → an Excel A1 formula body (no `=`). */
export function idFormToA1(src: string, ctx: ExportContext): { text: string; issues: Issue[] } {
  const issues: Issue[] = [];
  let spans: Span[];
  try {
    spans = scan(src.replace(/^=/, ""));
  } catch {
    issues.push({ kind: "lost", what: "a formula that does not parse" });
    return { text: `"${src.replaceAll('"', '""')}"`, issues };
  }
  let out = "";
  let rangeSheet = null as ExportSheet | null;
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i] as Span;
    if (span.t !== "ident") {
      out += span.raw;
      if (!(span.t === "op" && span.v === ":") && span.t !== "ws") rangeSheet = null;
      continue;
    }
    if (isCall(spans, i)) {
      const fn = span.v.toUpperCase();
      out += XLFN.has(fn) ? `_xlfn.${XLWS.has(fn) ? "_xlws." : ""}${fn}` : fn;
      continue;
    }
    // An error literal (`#N/A`) goes out as it is.
    if (span.v.startsWith("#")) {
      out += span.v;
      continue;
    }
    const p = parseIdent(span);
    const prev = spans[nextSolid(spans, i, -1)];
    const afterColon = prev?.t === "op" && prev.v === ":";
    const sheet: ExportSheet =
      (p.sheetId ? ctx.sheets.get(p.sheetId) : undefined) ??
      (afterColon && rangeSheet ? rangeSheet : ctx.self);
    const prefix = sheet === ctx.self || afterColon ? "" : excelSheetPrefix(sheet.excelName);
    const col = sheet.colIndex.get(p.ref);
    if (col === undefined || p.dotted) {
      if (p.sheetId || p.rowId || p.here) {
        issues.push({ kind: "lost", what: `a reference to a missing column (${p.ref})` });
        out += "#REF!";
        continue;
      }
      const upper = span.v.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") {
        out += upper;
        continue;
      }
      const def = ctx.def(span.v);
      if (def !== undefined) out += def;
      else {
        issues.push({ kind: "lost", what: `the name ${span.v}` });
        out += "#NAME?";
      }
      continue;
    }
    rangeSheet = sheet;
    const letters = `${p.colAbs ? "$" : ""}${colLetters(col)}`;
    if (p.here) {
      out += `${prefix}${letters}${a1Row(sheet, ctx.row)}`;
      continue;
    }
    if (p.rowId !== undefined) {
      const row = sheet.rowIndex.get(p.rowId);
      if (row === undefined) {
        issues.push({ kind: "lost", what: "a reference to a deleted row" });
        out += "#REF!";
        continue;
      }
      out += `${prefix}${letters}${p.rowAbs ? "$" : ""}${a1Row(sheet, row)}`;
      continue;
    }
    // A bare column: the whole column, its data rows only (Appendix C). `a:b` of two bare
    // columns becomes one rectangle.
    const colonAt = nextSolid(spans, i, 1);
    const colon = spans[colonAt];
    const right = spans[nextSolid(spans, colonAt, 1)];
    if (colon?.t === "op" && colon.v === ":" && right?.t === "ident") {
      const q = parseIdent(right);
      const other = sheet.colIndex.get(q.ref);
      if (other !== undefined && !q.rowId && !q.here) {
        out += `${prefix}${wholeColumn(sheet, Math.min(col, other), Math.max(col, other))}`;
        i = nextSolid(spans, colonAt, 1);
        continue;
      }
    }
    out += `${prefix}${wholeColumn(sheet, col, col)}`;
  }
  return { text: out, issues };
}
