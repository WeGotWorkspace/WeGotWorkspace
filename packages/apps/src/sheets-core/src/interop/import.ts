import * as Y from "yjs";
import type ExcelJS from "exceljs";
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CELLS,
  IMPORT_MAX_TEXT,
  ImportError,
  precheckSheetJs,
  precheckXlsx,
  SHEETJS_MAX_ROWS,
} from "./import-guard";
import type * as XLSX from "xlsx";
import { isCellError, type Value } from "../formula/eval";
import { WorkbookEngine } from "../engine/engine";
import { ERROR_LITERALS } from "../formula/tokenize";
import { errorText } from "../grid/format-value";
import { bookToDoc, docToYcsv, type ParsedBook, type ParsedSheet } from "../model/file";
import { refsThatMustBeQuoted } from "../model/id-refs";
import { resolveOrder } from "../model/order";
import { slugSheetRef } from "../model/sheet-ref";
import { partsOf, sheetIds, sheetsOf } from "../model/workbook";
import { detectHeader } from "../ycsv/header";
import type { ColumnDef } from "../ycsv/types";
import { canonicalNumber } from "./numbers";
import { sheetsImportLabels } from "./sheets-import-labels";
import {
  a1ToFileForm,
  colIndex,
  colLetters,
  openFormulaToA1,
  type ImportContext,
  type ImportSheet,
} from "./a1";

/**
 * Import (#2443, spike 11, ycsv-spec Appendix C): XLSX through exceljs, ODS and Apple
 * Numbers through SheetJS CE. Both readers fill one neutral shape (`SourceBook`); one
 * converter turns that into a YCSV workbook and a report of everything that changed.
 * Lossy is fine, silent loss is not: every loss is in the report, and every formula whose
 * result differs from the value the source app saved is listed with both values.
 */

export {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CELLS,
  IMPORT_MAX_TEXT,
  IMPORT_MAX_XML,
  ImportError,
  precheckXlsx,
} from "./import-guard";

export type SourceValue = string | number | boolean | Date | { error: string } | null;

export type SourceCell = {
  value: SourceValue;
  /** Excel A1 formula body, no `=`. */
  formula?: string;
  numFmt?: string;
  bold?: boolean;
  note?: boolean;
  link?: boolean;
  rich?: boolean;
};

export type SourceSheet = {
  name: string;
  hidden: boolean;
  /** Dense grid, row-major, A1 row 1 first. */
  grid: (SourceCell | undefined)[][];
  merges: string[];
  /** Frozen rows / columns counted from the top-left, as in the file. */
  freeze?: { rows: number; columns: number };
  /** Column width in pixels by position. */
  widths: (number | undefined)[];
  /** A1 address → rule. */
  validations: Map<string, { type: string; formulae?: unknown[]; operator?: string }>;
};

export type SourceBook = {
  format: "xlsx" | "ods" | "numbers" | "xls";
  sheets: SourceSheet[];
  /** Defined names: an A1 ref or a constant. */
  names: { name: string; ref: string; sheet?: number }[];
  /** False for Apple Numbers: SheetJS CE reads values only. */
  formulas: boolean;
};

export type ReportItem = {
  kind: "lost" | "changed" | "mismatch" | "note";
  what: string;
  /** Sheet name and A1 address. */
  cells?: string[];
  expected?: string;
  got?: string;
};

export type ImportReport = {
  source: string;
  format: SourceBook["format"];
  sheets: number;
  cells: number;
  formulas: number;
  items: ReportItem[];
};

export { canonicalNumber };

export type ImportResult = { text: string; report: ImportReport };

export function formatOf(fileName: string): SourceBook["format"] | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "xlsx" || ext === "xlsm") return "xlsx";
  if (ext === "ods") return "ods";
  if (ext === "numbers") return "numbers";
  if (ext === "xls") return "xls";
  return null;
}

// ------------------------------------------------------------------ readers

function excelValue(cell: ExcelJS.Cell): SourceCell {
  const out: SourceCell = { value: null };
  const v = cell.value as unknown;
  if (cell.numFmt) out.numFmt = cell.numFmt;
  if (cell.font?.bold) out.bold = true;
  if (cell.note) out.note = true;
  if (v === null || v === undefined) return out;
  if (typeof v === "object" && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if ("formula" in o || "sharedFormula" in o) {
      out.formula = cell.formula || undefined;
      const result = o.result as unknown;
      out.value =
        result === undefined || result === null
          ? null
          : typeof result === "object" && !(result instanceof Date)
            ? { error: String((result as { error?: unknown }).error ?? "#VALUE!") }
            : (result as SourceValue);
      return out;
    }
    if ("richText" in o) {
      out.value = (o.richText as { text: string }[]).map((part) => part.text).join("");
      out.rich = true;
      return out;
    }
    if ("hyperlink" in o) {
      const text = o.text as unknown;
      out.value =
        typeof text === "string"
          ? text
          : text && typeof text === "object" && "richText" in (text as object)
            ? (text as { richText: { text: string }[] }).richText.map((p) => p.text).join("")
            : String(o.hyperlink);
      out.link = true;
      return out;
    }
    if ("error" in o) {
      out.value = { error: String(o.error) };
      return out;
    }
    out.value = String(cell.text ?? "");
    return out;
  }
  out.value = v as SourceValue;
  return out;
}

export async function readXlsx(bytes: ArrayBuffer): Promise<SourceBook> {
  precheckXlsx(bytes);
  const { default: ExcelJSLib } = (await import("exceljs")) as unknown as {
    default: typeof ExcelJS;
  };
  const wb = new ExcelJSLib.Workbook();
  try {
    await wb.xlsx.load(bytes);
  } catch {
    throw new ImportError("unreadable");
  }
  const sheetNames = wb.worksheets.map((ws) => ws.name);
  // The limit is for the whole workbook, as in the SheetJS path.
  let cells = 0;
  const sheets = wb.worksheets.map((ws): SourceSheet => {
    const grid: (SourceCell | undefined)[][] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (cell.type === 1 /* Merge */) return;
        cells += 1;
        if (cells > IMPORT_MAX_CELLS) throw new ImportError("too-large");
        const line = (grid[rowNumber - 1] ??= []);
        line[colNumber - 1] = excelValue(cell);
      });
    });
    const view = ws.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined;
    const widths: (number | undefined)[] = [];
    const columnCount = Math.min(ws.columnCount, 1000);
    for (let c = 1; c <= columnCount; c += 1) {
      const width = ws.getColumn(c).width;
      widths[c - 1] = width ? Math.round(width * 7) : undefined;
    }
    return {
      name: ws.name,
      hidden: ws.state !== "visible" && ws.state !== undefined,
      grid,
      merges: ((ws.model as { merges?: string[] }).merges ?? []).slice(),
      freeze:
        view?.state === "frozen"
          ? { rows: view.ySplit ?? 0, columns: view.xSplit ?? 0 }
          : undefined,
      widths,
      validations: new Map(
        Object.entries(
          (ws as unknown as { dataValidations: { model: Record<string, unknown> } }).dataValidations
            .model,
        ).filter(([, rule]) => rule) as [string, { type: string; formulae?: unknown[] }][],
      ),
    };
  });
  const names: SourceBook["names"] = [];
  for (const entry of wb.definedNames.model as { name: string; ranges: string[] }[]) {
    if (entry.ranges.length !== 1) continue;
    names.push({ name: entry.name, ref: entry.ranges[0] as string });
  }
  void sheetNames;
  return { format: "xlsx", sheets, names, formulas: true };
}

function sheetjsValue(cell: XLSX.CellObject, ods: boolean): SourceCell {
  const out: SourceCell = { value: null };
  if (cell.z && typeof cell.z === "string") out.numFmt = cell.z;
  if (cell.c && cell.c.length) out.note = true;
  if (cell.l) out.link = true;
  if (cell.f) out.formula = ods ? openFormulaToA1(cell.f) : cell.f;
  switch (cell.t) {
    case "n":
    case "s":
    case "b":
      out.value = cell.v as number | string | boolean;
      break;
    case "d":
      out.value = cell.v instanceof Date ? cell.v : new Date(String(cell.v));
      break;
    case "e":
      out.value = { error: cell.w ?? "#VALUE!" };
      break;
    default:
      out.value = null;
  }
  return out;
}

export async function readWithSheetJs(
  bytes: ArrayBuffer,
  format: "ods" | "numbers" | "xls",
  maxRows = SHEETJS_MAX_ROWS, // a test passes a small one: a long sheet is slow to build
): Promise<SourceBook> {
  precheckSheetJs(bytes, format);
  const XLSXLib = (await import("xlsx")) as typeof XLSX;
  let wb: XLSX.WorkBook;
  try {
    wb = XLSXLib.read(new Uint8Array(bytes), {
      type: "array",
      cellFormula: format !== "numbers",
      cellDates: true,
      cellNF: true,
      dense: true,
      sheetRows: maxRows,
    });
  } catch {
    throw new ImportError("unreadable");
  }
  const ods = format === "ods";
  let cells = 0;
  const sheets = wb.SheetNames.map((name, index): SourceSheet => {
    const ws = wb.Sheets[name] as XLSX.WorkSheet & { "!data"?: XLSX.CellObject[][] };
    if (ws["!fullref"]) throw new ImportError("too-large"); // cut short at SHEETJS_MAX_ROWS
    const data = ws["!data"] ?? [];
    const grid: (SourceCell | undefined)[][] = [];
    data.forEach((row, r) => {
      if (!row) return;
      row.forEach((cell, c) => {
        if (!cell || cell.t === "z") return;
        cells += 1;
        if (cells > IMPORT_MAX_CELLS) throw new ImportError("too-large");
        (grid[r] ??= [])[c] = sheetjsValue(cell, ods);
      });
    });
    return {
      name,
      hidden: Boolean(wb.Workbook?.Sheets?.[index]?.Hidden),
      grid,
      merges: (ws["!merges"] ?? []).map((m) => XLSXLib.utils.encode_range(m)),
      widths: (ws["!cols"] ?? []).map((col) => (col?.wpx ? Math.round(col.wpx) : undefined)),
      validations: new Map(),
    };
  });
  const names: SourceBook["names"] = (wb.Workbook?.Names ?? []).map((n) => ({
    name: n.Name,
    ref: ods ? openFormulaToA1(n.Ref) : n.Ref,
    sheet: n.Sheet,
  }));
  return { format, sheets, names, formulas: format !== "numbers" };
}

export async function readSource(bytes: ArrayBuffer, fileName: string): Promise<SourceBook> {
  const format = formatOf(fileName);
  if (!format) throw new ImportError("unsupported");
  if (bytes.byteLength > IMPORT_MAX_BYTES) throw new ImportError("too-big");
  return format === "xlsx" ? readXlsx(bytes) : readWithSheetJs(bytes, format);
}

// ------------------------------------------------------------------ values

const TYPED_TEXT =
  /^\s*-?\d+([.,]\d+)?\s*$|^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$|^\d{1,2}:\d{2}(:\d{2})?$|^(true|false)$/i;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** ISO text for a date from a spreadsheet (UTC, as the readers give it). */
export function isoOf(date: Date): string {
  const y = date.getUTCFullYear();
  const day = `${y}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const seconds = date.getUTCHours() * 3600 + date.getUTCMinutes() * 60 + date.getUTCSeconds();
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
  // A time without a date sits on Excel's day 0 (1899-12-30, or 1899-12-31 in some readers).
  if (y === 1899 || (y === 1900 && date.getUTCMonth() === 0 && date.getUTCDate() === 0))
    return time;
  return seconds === 0 ? day : `${day}T${time}`;
}

/**
 * An error value as the formula that gives it (§7.7): `#N/A` is `=NA()`, the others their
 * literal (`=#DIV/0!`). An error our formulas do not know (`#NULL!`, `#SPILL!`) is `#VALUE!`.
 */
export function errorFormula(error: string): string {
  const upper = error.toUpperCase();
  if (upper === "#N/A") return "=NA()";
  return ERROR_LITERALS.includes(upper) ? `=${upper}` : "=#VALUE!";
}

/** A source value as YCSV cell text (§7). */
export function cellText(value: SourceValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return canonicalNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : isoOf(value);
  if (typeof value === "object") return errorFormula(value.error);
  // Text that would read as a number, date, boolean or formula is a literal (§7.5).
  if (value.startsWith("=") || value.startsWith("'") || TYPED_TEXT.test(value)) return `'${value}`;
  return value;
}

/** For header detection: how a cell reads in a plain CSV. */
function sniffText(cell: SourceCell | undefined): string {
  if (!cell) return "";
  if (cell.formula) return `=${cell.formula}`;
  const v = cell.value;
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && !(v instanceof Date)) return v.error;
  return cellText(v);
}

const excelSerial = (date: Date) => date.getTime() / 86_400_000 + 25_569;

function displayOf(value: SourceValue | Value | undefined): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return isoOf(value);
  if (typeof value === "object") return value.error;
  if (typeof value === "number") return canonicalNumber(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (isCellError(value)) return errorText(value);
  return value;
}

/** Same result? Numbers to 9 significant digits, dates as serials or ISO text. */
export function sameValue(cached: SourceValue, got: Value | undefined): boolean {
  if (cached === null) return true;
  if (got === undefined) return false;
  if (typeof cached === "object" && !(cached instanceof Date)) {
    return typeof got === "string" && isCellError(got) && errorText(got) === cached.error;
  }
  if (isCellError(got)) return false;
  if (cached instanceof Date) {
    if (typeof got === "number") return Math.abs(got - excelSerial(cached)) < 1e-6;
    return got === isoOf(cached) || got === isoOf(cached).slice(0, 10);
  }
  if (typeof cached === "number") {
    const n =
      typeof got === "number" ? got : typeof got === "string" && got !== "" ? Number(got) : NaN;
    if (Number.isNaN(n)) return cached === 0 && got === "";
    return Math.abs(n - cached) <= 1e-9 * Math.max(1, Math.abs(cached));
  }
  if (typeof cached === "boolean") return got === cached;
  return String(got) === cached;
}

// ------------------------------------------------------------------ column types

function columnFormat(cells: SourceCell[]): Partial<ColumnDef> {
  const filled = cells.filter((cell) => cell.value !== null && cell.value !== "");
  if (filled.length === 0) return {};
  const most = (test: (cell: SourceCell) => boolean) =>
    filled.filter(test).length > filled.length / 2;
  if (most((cell) => cell.value instanceof Date)) {
    const dates = filled
      .filter((cell) => cell.value instanceof Date)
      .map((c) => isoOf(c.value as Date));
    if (dates.every((d) => /^\d{2}:/.test(d))) return { type: "time" };
    return dates.some((d) => d.includes("T")) ? { type: "datetime" } : { type: "date" };
  }
  const numbers = filled.filter((cell) => typeof cell.value === "number");
  if (numbers.length <= filled.length / 2) return {};
  const fmt = numbers.find((cell) => cell.numFmt && cell.numFmt !== "General")?.numFmt ?? "";
  if (!fmt || !numbers.every((cell) => (cell.numFmt ?? "") === fmt)) return {};
  const decimals = /0\.(0+)/.exec(fmt)?.[1]?.length;
  const digits =
    decimals === undefined
      ? {}
      : { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  if (fmt.includes("%")) return { type: "percent", ...digits };
  const currency = fmt.includes("€")
    ? "EUR"
    : fmt.includes("£")
      ? "GBP"
      : fmt.includes("$")
        ? "USD"
        : null;
  if (currency) return { type: "currency", currency, ...digits };
  if (decimals !== undefined || fmt.includes("#,##")) return { type: "number", ...digits };
  return {};
}

const VOLATILE = /\b(TODAY|NOW|RAND|RANDBETWEEN|RANDARRAY|OFFSET|INDIRECT)\s*\(/i;

// ------------------------------------------------------------------ convert

type Collector = {
  add(kind: ReportItem["kind"], what: string, cell?: string): void;
  items(): ReportItem[];
};

function collector(): Collector {
  const map = new Map<string, ReportItem>();
  return {
    add(kind, what, cell) {
      const key = `${kind}\u0000${what}`;
      let item = map.get(key);
      if (!item) {
        item = { kind, what, cells: [] };
        map.set(key, item);
      }
      if (cell) item.cells?.push(cell);
    },
    items: () =>
      [...map.values()].map((item) =>
        item.cells?.length ? item : { kind: item.kind, what: item.what },
      ),
  };
}

function uniqueRef(base: string, taken: Set<string>): string {
  let ref = base;
  for (let k = 2; taken.has(ref.toLowerCase()); k += 1) ref = `${base} ${k}`;
  taken.add(ref.toLowerCase());
  return ref;
}

type Planned = {
  source: SourceSheet;
  info: ImportSheet;
  headerTexts: string[];
  width: number;
  /** Data rows: A1 row = index + 1 + offset. */
  data: (SourceCell | undefined)[][];
};

function plan(book: SourceBook, report: Collector): Planned[] {
  const takenSheets = new Set<string>();
  let cells = 0;
  return book.sheets.map((source, s) => {
    // Trim trailing empty rows and columns (§7.2: they carry no meaning).
    const grid = source.grid;
    let height = grid.length;
    while (height > 0 && !(grid[height - 1] ?? []).some((cell) => cell && sniffText(cell) !== ""))
      height -= 1;
    let width = 0;
    for (let r = 0; r < height; r += 1) {
      const row = grid[r] ?? [];
      for (let c = row.length - 1; c >= width; c -= 1)
        if (row[c] && sniffText(row[c]) !== "") {
          width = c + 1;
          break;
        }
    }
    // Before the sniff pads rows to this width; convertBook checks the exact count.
    cells += width * height;
    if (cells > IMPORT_MAX_CELLS) throw new ImportError("too-large");
    const sniff = Array.from({ length: Math.min(height, 200) }, (_, r) => {
      const row = grid[r];
      const out: string[] = [];
      for (let c = 0; c < width; c += 1) out.push(sniffText(row?.[c]));
      return out;
    });
    const header = detectHeader(sniff);
    const taken = new Set<string>();
    const headerTexts: string[] = [];
    const refs: string[] = [];
    for (let c = 0; c < width; c += 1) {
      if (header) {
        const text = (sniff[0]?.[c] ?? "").trim();
        const ref = uniqueRef(text || colLetters(c), taken);
        if (text && ref !== text)
          report.add("changed", `Columns with the same name were renamed (“${ref}”)`);
        headerTexts.push(ref);
        refs.push(ref);
      } else {
        refs.push(uniqueRef(colLetters(c), taken));
      }
    }
    const ref = uniqueRef(slugSheetRef(source.name) || `sheet${s + 1}`, takenSheets);
    const rows = Math.max(0, height - (header ? 1 : 0));
    // Array.from, not map: the grid is sparse and map skips holes (empty rows keep their number).
    const data = Array.from({ length: rows }, (_, r) => grid[r + (header ? 1 : 0)] ?? []);
    return {
      source,
      info: { name: source.name, ref, refs, header, rows, quoted: refsThatMustBeQuoted(refs) },
      headerTexts,
      width,
      data,
    };
  });
}

function quoteAddr(ref: string, quoted: ReadonlySet<string>): string {
  return quoted.has(ref) ? `'${ref.replaceAll("'", "''")}'` : ref;
}

/** Turn a neutral source book into YCSV text plus the report. */
export function convertBook(book: SourceBook, sourceName: string): ImportResult {
  const report = collector();
  if (book.sheets.length === 0) throw new ImportError("empty");
  const planned = plan(book, report);
  const sheets = planned.map((p) => p.info);
  for (const info of sheets) report.add("note", sheetsImportLabels.header(info.header), info.name);
  const defs: Record<string, unknown> = {};
  const namesFor: Map<string, string>[] = sheets.map(() => new Map());
  for (const entry of book.names) {
    const constant = /^-?\d+(\.\d+)?$/.test(entry.ref.trim())
      ? Number(entry.ref.trim())
      : /^"(?:[^"]|"")*"$/.test(entry.ref.trim())
        ? entry.ref.trim().slice(1, -1).replaceAll('""', '"')
        : undefined;
    if (constant !== undefined) {
      const key = /^[\p{L}_][\p{L}\p{N}_]*$/u.test(entry.name)
        ? entry.name
        : entry.name.replace(/\W/g, "_");
      defs[key] = constant;
      namesFor.forEach((map) => map.set(entry.name.toLowerCase(), key));
      continue;
    }
    sheets.forEach((_, s) => {
      const out = a1ToFileForm(entry.ref.replace(/^=/, ""), {
        sheets,
        self: s,
        names: new Map(),
        row: 1,
      });
      if (!out.fallback && !out.issues.length) namesFor[s]!.set(entry.name.toLowerCase(), out.text);
    });
    if (namesFor.every((map) => !map.has(entry.name.toLowerCase())))
      report.add("lost", `A named range Sheets could not translate (${entry.name})`);
    else report.add("changed", "Named ranges were written out into the formulas that use them");
  }

  type Check = {
    sheet: number;
    row: number;
    col: number;
    cached: SourceValue;
    formula: string;
    at: string;
  };
  // Before the rows are padded to their sheet's width.
  const totalCells = planned.reduce((sum, p) => sum + p.width * (p.info.rows + 1), 0);
  if (totalCells > IMPORT_MAX_CELLS) throw new ImportError("too-large");
  const checks: Check[] = [];
  let cellCount = 0;
  let formulaCount = 0;
  const parsedSheets: ParsedSheet[] = planned.map((p, s) => {
    const { info, source } = p;
    const offset = info.header ? 1 : 0;
    const addr = (r: number, c: number) => `${source.name} ${colLetters(c)}${r + 1 + offset}`;
    const cellsMeta: Record<string, Record<string, unknown>> = {};
    const rows = Array.from({ length: p.data.length }, (_, r) => {
      const row = p.data[r] ?? [];
      const out: string[] = [];
      for (let c = 0; c < p.width; c += 1) {
        const cell = row[c];
        if (!cell) {
          out.push("");
          continue;
        }
        cellCount += 1;
        if (cell.note) report.add("lost", "Notes are not kept (Sheets uses comments)", addr(r, c));
        if (cell.link) report.add("changed", "Links were kept as plain text", addr(r, c));
        if (cell.rich)
          report.add("changed", "Mixed text styles inside a cell were dropped", addr(r, c));
        if (cell.bold) report.add("lost", "Bold text in single cells is not kept", addr(r, c));
        if (cell.formula && book.formulas) {
          formulaCount += 1;
          const t = a1ToFileForm(cell.formula, {
            sheets,
            self: s,
            names: namesFor[s] as Map<string, string>,
            row: r + 1 + offset,
          });
          for (const issue of t.issues)
            report.add(
              issue.kind === "lost" ? "lost" : "changed",
              `Formula part not kept: ${issue.what}`,
              addr(r, c),
            );
          if (t.fallback) {
            out.push(cellText(cell.value));
            const at = `${quoteAddr(info.refs[c] as string, info.quoted)}${r + 1}`;
            cellsMeta[at] = { source_formula: `=${cell.formula}` };
            report.add(
              "lost",
              "Formulas kept as their last value (the original is saved with the cell)",
              addr(r, c),
            );
            continue;
          }
          out.push(`=${t.text}`);
          checks.push({
            sheet: s,
            row: r,
            col: c,
            cached: cell.value,
            formula: `=${cell.formula}`,
            at: addr(r, c),
          });
          continue;
        }
        if (typeof cell.value === "object" && cell.value !== null && !(cell.value instanceof Date))
          report.add("changed", "Error values were kept as formulas that give them", addr(r, c));
        out.push(cellText(cell.value));
      }
      return out;
    });
    const columns: ColumnDef[] = info.refs.map((ref, c) => {
      const def: ColumnDef = {
        ref,
        ...columnFormat(
          p.data.map((row) => row[c]).filter((cell): cell is SourceCell => Boolean(cell)),
        ),
      };
      const width = source.widths[c];
      if (width && Math.abs(width - 100) > 2) def.width = width;
      const columnCells = p.data.map((row) => row[c]).filter(Boolean) as SourceCell[];
      if (columnCells.length > 1 && columnCells.every((cell) => cell.bold))
        def.style = { bold: true };
      return def;
    });
    // Validation rules (the reader lists one per cell): a rule over all the data rows of a
    // column becomes the column's rule; one over a part of a column, or a second rule in the
    // column, becomes a sheet-level rule with an address (§3.3.2, §3.6).
    type SourceRule = { type: string; formulae?: unknown[]; operator?: string };
    const perColumn = new Map<number, Map<string, { rule: SourceRule; rows: number[] }>>();
    let validationLost = false;
    for (const [address, rule] of source.validations) {
      const m = /^([A-Z]+)(\d+)$/.exec(address);
      if (!m) continue;
      const c = colIndex(m[1] as string);
      const dataRow = Number(m[2]) - offset;
      if (dataRow < 1 || dataRow > p.data.length || c >= p.width) continue;
      const kinds = perColumn.get(c) ?? new Map();
      const key = JSON.stringify(rule);
      const entry = kinds.get(key) ?? { rule, rows: [] };
      entry.rows.push(dataRow);
      kinds.set(key, entry);
      perColumn.set(c, kinds);
    }
    const rangeRules: Record<string, unknown>[] = [];
    for (const [c, kinds] of perColumn) {
      const def = columns[c] as ColumnDef;
      for (const { rule, rows: ruleRows } of kinds.values()) {
        const first = String(rule.formulae?.[0] ?? "");
        let validate: Record<string, unknown> | null = null;
        if (rule.type === "list" && /^".*"$/.test(first)) {
          validate = {
            list: first
              .slice(1, -1)
              .split(",")
              .map((v) => v.trim()),
          };
        } else if (
          (rule.type === "whole" || rule.type === "decimal") &&
          rule.operator === "between"
        ) {
          validate = {
            range: {
              min: Number(rule.formulae?.[0]),
              max: Number(rule.formulae?.[1]),
              ...(rule.type === "whole" ? { integer: true } : {}),
            },
          };
        }
        if (!validate) {
          validationLost = true;
          continue;
        }
        ruleRows.sort((x, y) => x - y);
        if (kinds.size === 1 && ruleRows.length === p.data.length) {
          def.validate = validate;
          continue;
        }
        // Runs of consecutive rows: one address each (`status2:status5`).
        const ref = quoteAddr(info.refs[c] as string, info.quoted);
        for (let i = 0; i < ruleRows.length;) {
          let j = i;
          while (j + 1 < ruleRows.length && ruleRows[j + 1] === (ruleRows[j] as number) + 1) j += 1;
          const from = ruleRows[i] as number;
          const to = ruleRows[j] as number;
          rangeRules.push({
            at: from === to ? `${ref}${from}` : `${ref}${from}:${ref}${to}`,
            ...validate,
          });
          i = j + 1;
        }
      }
    }
    if (validationLost) report.add("lost", `Some validation rules were not kept (${source.name})`);
    if (source.merges.length)
      report.add(
        "lost",
        `Merged cells were split; the value stays in the first cell (${source.name}: ${source.merges.slice(0, 5).join(", ")}${source.merges.length > 5 ? ", …" : ""})`,
      );
    if (source.hidden) report.add("changed", `A hidden sheet is shown (${source.name})`);
    const meta: Record<string, unknown> = { header: info.header };
    if (source.freeze && (source.freeze.rows > 0 || source.freeze.columns > 0)) {
      const rowsFrozen = source.freeze.rows + (info.header ? 0 : 1);
      const freeze: Record<string, number> = {};
      if (rowsFrozen > 1) freeze.rows = rowsFrozen;
      if (source.freeze.columns > 0) freeze.columns = source.freeze.columns;
      if (Object.keys(freeze).length) meta.freeze = freeze;
    }
    if (Object.keys(cellsMeta).length) meta.cells = cellsMeta;
    if (rangeRules.length) meta.validate = rangeRules;
    return {
      ref: info.ref,
      name: source.name !== info.ref ? source.name : undefined,
      file: {
        frontmatter: {},
        columns,
        header: info.header ? p.headerTexts : [],
        rows,
        hasHeader: info.header,
      },
      meta,
    };
  });
  const parsed: ParsedBook = {
    book: { ycsv_version: 1, ...(Object.keys(defs).length ? { defs } : {}) },
    sheets: parsedSheets,
  };
  const doc = new Y.Doc();
  bookToDoc(parsed, doc);
  const text = docToYcsv(doc);
  if (text.length > IMPORT_MAX_TEXT) throw new ImportError("too-large");

  if (!book.formulas)
    report.add(
      "note",
      "This file came in without formulas: Sheets reads the last values from Numbers files. To keep formulas, export from Numbers as Excel (.xlsx) and import that.",
    );

  // Every formula's result against the value the source app saved (Appendix C).
  if (checks.length) {
    const engine = new WorkbookEngine(doc);
    try {
      const ids = sheetIds(doc);
      const rowIdsOf = ids.map((id) => {
        const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
        return resolveOrder(p.rowOrder.toArray(), p.rowData);
      });
      for (const check of checks) {
        const sheetId = ids[check.sheet] as string;
        const rowId = rowIdsOf[check.sheet]?.[check.row] as string;
        const ref = sheets[check.sheet]?.refs[check.col] as string;
        const got = engine.value(sheetId, ref, rowId);
        if (sameValue(check.cached, got)) continue;
        // A value that changes by itself (TODAY, NOW, RAND) cannot be compared.
        if (VOLATILE.test(check.formula)) continue;
        const items = report as Collector & { mismatches?: ReportItem[] };
        (items.mismatches ??= []).push({
          kind: "mismatch",
          what: check.formula,
          cells: [check.at],
          expected: displayOf(check.cached),
          got: displayOf(got),
        });
      }
    } finally {
      engine.destroy();
    }
  }
  doc.destroy();
  const mismatches = (report as Collector & { mismatches?: ReportItem[] }).mismatches ?? [];
  return {
    text,
    report: {
      source: sourceName,
      format: book.format,
      sheets: book.sheets.length,
      cells: cellCount,
      formulas: formulaCount,
      items: [...report.items(), ...mismatches],
    },
  };
}

/** Read a spreadsheet file and convert it (run this in a worker). */
export async function importSpreadsheet(
  bytes: ArrayBuffer,
  fileName: string,
): Promise<ImportResult> {
  const book = await readSource(bytes, fileName);
  const base = fileName.replace(/\.[^.]+$/, "");
  return convertBook(book, base ? fileName : "file");
}

/** Optional: the A1 context type, for tests. */
export type { ImportContext };
