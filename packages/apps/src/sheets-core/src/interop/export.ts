import { cellLink } from "../grid/links";
import type * as Y from "yjs";
import type ExcelJS from "exceljs";
import type { Value } from "../formula/eval";
import { isCellError } from "../formula/eval";
import { errorText } from "../grid/format-value";
import { serializeCsv, type CsvDelimiter } from "../ycsv/csv";
import { readMergeIds, resolveMerges } from "../model/merges";
import { CELL_META, type CellMetaMap } from "../model/cell-meta";
import { readFreeze, readRowHeights } from "../model/ops";
import { readWrapStyles } from "../model/cell-wrap-file";
import { resolveOrder } from "../model/order";
import { normalizeTabColor } from "../model/tab-color";
import { readColumn, type SheetColumn } from "../model/view";
import { bookOf, partsOf, sheetIds, sheetsOf } from "../model/workbook";
import { colLetters, idFormToA1, type ExportSheet, type Issue } from "./a1";
import { addConditionalFormats, styleWithChainBases } from "./export-cond-format";
import { canonicalNumber } from "./numbers";

/**
 * Export (#2444, spike 11): XLSX through exceljs, CSV of one sheet. Formulas go out as A1
 * formulas without cached values and the workbook asks for a full recalculation on load
 * (Appendix C: never write values the engine may have got wrong).
 */

type SheetData = {
  id: string;
  name: string;
  info: ExportSheet;
  columns: SheetColumn[];
  rowIds: string[];
  rows: Y.Map<Y.Map<string>>;
  meta: Y.Map<unknown>;
};

/** Excel: at most 31 characters, none of `[]:*?/\`, unique case-insensitively. */
export function excelSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name, i) => {
    const base = (name.replace(/[[\]:*?/\\]/g, " ").trim() || `Sheet${i + 1}`).slice(0, 31);
    let candidate = base;
    for (let k = 2; used.has(candidate.toLowerCase()); k += 1) {
      const tail = ` ${k}`;
      candidate = `${base.slice(0, 31 - tail.length)}${tail}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function collect(doc: Y.Doc): SheetData[] {
  const ids = sheetIds(doc);
  const names = ids.map((id) => {
    const map = sheetsOf(doc).get(id);
    const name = map?.get("name");
    return typeof name === "string" ? name : String(map?.get("ref") ?? "");
  });
  const excel = excelSheetNames(names);
  return ids.map((id, i) => {
    const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
    const rowIds = resolveOrder(p.rowOrder.toArray(), p.rowData);
    const colIds = resolveOrder(p.colOrder.toArray(), p.colData);
    const columns = colIds.map((colId) => readColumn(colId, p.colData.get(colId)));
    const rowIndex = new Map<string, number>();
    rowIds.forEach((rowId, r) => rowIndex.set(rowId, r));
    const colIndex = new Map<string, number>();
    columns.forEach((col, c) => colIndex.set(col.ref, c));
    return {
      id,
      name: names[i] as string,
      info: {
        sheetId: id,
        excelName: excel[i] as string,
        colIndex,
        rowIndex,
        rows: rowIds.length,
        header: p.meta.get("header") !== false,
      },
      columns,
      rowIds,
      rows: p.rowData,
      meta: p.meta,
    };
  });
}

/** A def as A1 text: constants are inlined (Excel names cannot hold YCSV defs as they are). */
function defText(defs: Record<string, unknown>, path: string): string | undefined {
  let current: unknown = defs;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    const key = Object.keys(current as object).find((k) => k.toLowerCase() === part.toLowerCase());
    if (key === undefined) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  if (typeof current === "number") return current < 0 ? `(${current})` : String(current);
  if (typeof current === "boolean") return current ? "TRUE" : "FALSE";
  if (typeof current === "string" && !current.startsWith("="))
    return `"${current.replaceAll('"', '""')}"`;
  return undefined;
}

/** Intl column options → an Excel number format. */
export function excelFormat(col: SheetColumn): string | undefined {
  const d = col.maximumFractionDigits ?? (col.type === "currency" ? 2 : undefined);
  const dec = d && d > 0 ? `.${"0".repeat(d)}` : "";
  switch (col.type) {
    case "currency": {
      const symbol = { EUR: "€", USD: "$", GBP: "£" }[col.currency ?? "EUR"] ?? col.currency;
      return `"${symbol}" #,##0${dec || ".00"}`;
    }
    case "percent":
      return `0${dec}%`;
    case "date":
      return "yyyy-mm-dd";
    case "time":
      return "hh:mm:ss";
    case "datetime":
      return "yyyy-mm-dd hh:mm:ss";
    case "number":
      return d === undefined ? undefined : `#,##0${dec}`;
    default:
      return undefined;
  }
}

const NUMBER = /^-?\d+(\.\d+)?$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** A YCSV literal as an Excel cell value (§7). */
export function literalCell(raw: string): ExcelJS.CellValue {
  if (raw.startsWith("'")) return raw.slice(1);
  if (NUMBER.test(raw)) return Number(raw);
  if (raw === "true") return true;
  if (raw === "false") return false;
  let m = ISO_DATE.exec(raw);
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  m = ISO_DATETIME.exec(raw);
  if (m)
    return new Date(
      Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] ?? 0),
      ),
    );
  m = TIME.exec(raw);
  if (m) return (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)) / 86_400;
  return raw;
}

const argb = (hex: string) => {
  const h = hex.slice(1);
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return `FF${full.toUpperCase()}`;
};

export type XlsxExport = { bytes: Uint8Array; issues: Issue[] };

/** The whole workbook as an XLSX file. */
export async function docToXlsx(doc: Y.Doc): Promise<XlsxExport> {
  const { default: ExcelJSLib } = (await import("exceljs")) as unknown as {
    default: typeof ExcelJS;
  };
  const sheets = collect(doc);
  const byId = new Map(sheets.map((s) => [s.id, s.info]));
  const defsRaw = bookOf(doc).get("defs");
  const defs = defsRaw && typeof defsRaw === "object" ? (defsRaw as Record<string, unknown>) : {};
  const issues: Issue[] = [];
  const wb = new ExcelJSLib.Workbook();
  wb.calcProperties.fullCalcOnLoad = true;
  for (const sheet of sheets) {
    const freeze = readFreeze(sheet.meta);
    const headerRows = sheet.info.header ? 1 : 0;
    const ySplit = freeze.rows > 0 ? freeze.rows + headerRows : headerRows;
    const tabColor = normalizeTabColor(sheet.meta.get("tab_color"));
    const ws = wb.addWorksheet(sheet.info.excelName, {
      ...(tabColor ? { properties: { tabColor: { argb: argb(tabColor) } } } : {}),
      views:
        ySplit > 0 || freeze.columns > 0
          ? [{ state: "frozen", xSplit: freeze.columns, ySplit }]
          : undefined,
    });
    sheet.columns.forEach((col, c) => {
      const column = ws.getColumn(c + 1);
      if (col.width) column.width = Math.round((col.width / 7) * 100) / 100;
    });
    if (sheet.info.header) {
      const row = ws.getRow(1);
      sheet.columns.forEach((col, c) => {
        const cell = row.getCell(c + 1);
        cell.value = col.name ?? col.ref;
        cell.font = { bold: true };
      });
    }
    const cellMeta = (sheet.meta.get(CELL_META) as CellMetaMap | undefined) ?? {};
    const rowHeights = readRowHeights(sheet.meta);
    const cellWrap = readWrapStyles(sheet.meta);
    sheet.rowIds.forEach((rowId, r) => {
      // A height set in the grid; rows without one grow to fit in Excel on open.
      const height = rowHeights[rowId];
      if (height)
        ws.getRow(r + 1 + headerRows).height = Math.round(((height * 72) / 96) * 100) / 100;
      const cells = sheet.rows.get(rowId);
      if (!cells) return;
      const row = ws.getRow(r + 1 + headerRows);
      sheet.columns.forEach((col, c) => {
        const raw = cells.get(col.colId);
        if (raw === undefined || raw === "") return;
        const cell = row.getCell(c + 1);
        const link = cellLink(raw);
        if (link) {
          // A real hyperlink (relationship in the sheet's .rels), so other apps open it.
          cell.value = { text: link.label, hyperlink: link.href } as ExcelJS.CellHyperlinkValue;
        } else if (raw.startsWith("=")) {
          const out = idFormToA1(raw, {
            sheets: byId,
            self: sheet.info,
            row: r,
            def: (path) => defText(defs, path),
          });
          for (const issue of out.issues)
            issues.push({
              ...issue,
              what: `${sheet.name} ${colLetters(c)}${r + 1 + headerRows}: ${issue.what}`,
            });
          cell.value = { formula: out.text } as ExcelJS.CellFormulaValue;
        } else {
          // A formula Sheets cannot run: the original goes back, the stored value is its result.
          const original = cellMeta[`${rowId}:${col.colId}`]?.source_formula;
          cell.value =
            typeof original === "string" && original.startsWith("=")
              ? ({
                  formula: original.slice(1),
                  result: literalCell(raw),
                } as ExcelJS.CellFormulaValue)
              : literalCell(raw);
        }
        const numFmt = excelFormat(col);
        if (numFmt) cell.numFmt = numFmt;
        else if (cell.value instanceof Date)
          cell.numFmt = /T|\d:\d/.test(raw) ? "yyyy-mm-dd hh:mm:ss" : "yyyy-mm-dd";
        else if (typeof cell.value === "number" && TIME.test(raw)) cell.numFmt = "hh:mm:ss";
        const style = styleWithChainBases(col);
        if (style) {
          if (style.bold || style.italic || style.underline || style.strikethrough || style.color)
            cell.font = {
              bold: style.bold,
              italic: style.italic,
              underline: style.underline,
              strike: style.strikethrough,
              color: style.color ? { argb: argb(style.color) } : undefined,
            };
          if (style.fill)
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(style.fill) } };
        }
        // A cell override beats the column's wrap, and `false` turns a wrapped column off.
        const wrap = cellWrap[`${rowId}:${col.colId}`] ?? style?.wrap;
        if (style?.align || wrap)
          cell.alignment = {
            ...(style?.align ? { horizontal: style.align } : null),
            ...(wrap ? { wrapText: true, vertical: "top" as const } : null),
          };
      });
    });
    // Merged cells (§3.8): the top-left value stays, the rest is empty by rule.
    const mergeRows = new Map(sheet.rowIds.map((id, i) => [id, i]));
    const mergeCols = new Map(sheet.columns.map((col, i) => [col.colId, i]));
    for (const m of resolveMerges(readMergeIds(sheet.meta), mergeRows, mergeCols))
      ws.mergeCells(m.r1 + 1 + headerRows, m.c1 + 1, m.r2 + 1 + headerRows, m.c2 + 1);
    // Conditional formatting rules of the columns (issue #2656): the preset ones as Excel rules.
    sheet.columns.forEach((col, c) => {
      const skipped = addConditionalFormats(ws, col, c, headerRows + 1, sheet.info.rows);
      if (skipped)
        issues.push({
          kind: "lost",
          what: `${sheet.name} ${colLetters(c)}: ${skipped} conditional formatting rule(s) with a custom formula are not in the Excel file`,
        });
    });
    // Column validation (§3.3.2) over the data rows: lists and number ranges.
    sheet.columns.forEach((col, c) => {
      const v = col.validate;
      if (!v || sheet.info.rows === 0) return;
      let rule: ExcelJS.DataValidation | null = null;
      if (Array.isArray(v.list))
        rule = {
          type: "list",
          allowBlank: !v.required,
          formulae: [`"${v.list.map(String).join(",")}"`],
        };
      else if (v.range && (v.range.min !== undefined || v.range.max !== undefined))
        rule = {
          type: v.range.integer ? "whole" : "decimal",
          operator:
            v.range.min !== undefined && v.range.max !== undefined
              ? "between"
              : v.range.min !== undefined
                ? "greaterThanOrEqual"
                : "lessThanOrEqual",
          allowBlank: !v.required,
          formulae:
            v.range.min !== undefined && v.range.max !== undefined
              ? [v.range.min, v.range.max]
              : [v.range.min ?? v.range.max],
        };
      if (!rule) return;
      for (let r = 0; r < sheet.info.rows; r += 1)
        ws.getCell(r + 1 + headerRows, c + 1).dataValidation = rule;
    });
  }
  const buffer = await wb.xlsx.writeBuffer();
  return { bytes: new Uint8Array(buffer as ArrayBuffer), issues };
}

/**
 * CSV/formula injection (OWASP): a value that is not a number but starts with `=`, `+`,
 * `-`, `@`, tab or CR is written with a leading `'`, so a spreadsheet app shows it as text
 * instead of running it.
 */
export function escapeCsvValue(text: string): string {
  if (text === "" || NUMBER.test(text) || /^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(text))
    return text;
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

function valueText(value: Value | undefined): string {
  if (value === undefined) return "";
  if (isCellError(value)) return errorText(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  // No float noise (0.1 + 0.2), never exponent form: the same canonical numbers as the file.
  if (typeof value === "number") return canonicalNumber(value);
  return String(value);
}

export type CsvExportOptions = {
  delimiter?: CsvDelimiter;
  /** `,` writes numbers as `1,5` (Excel's regional CSV next to `;`); default `.`. */
  decimalMark?: "." | ",";
  /** UTF-8 byte order mark so Excel reads accents; default on. */
  bom?: boolean;
};

/** Column types whose text is never a number, so `1.5` there stays as typed. */
const TEXT_TYPES = new Set(["string", "date", "time", "datetime", "boolean"]);

/**
 * One sheet as CSV or TSV: values only (formulas as their result), ISO dates, CRLF line
 * ends. Numbers are canonical (`1.5`) unless `decimalMark` is `,`; numbers in a column
 * typed as text stay as typed. Quoting follows RFC 4180 for every separator.
 */
export function sheetToCsv(
  doc: Y.Doc,
  sheetId: string,
  formulaValue: (sheetId: string, ref: string, rowId: string) => Value | undefined,
  options: CsvExportOptions | CsvDelimiter = {},
): string {
  const {
    delimiter = ",",
    decimalMark = ".",
    bom = true,
  } = typeof options === "string" ? { delimiter: options } : options;
  const mark = (text: string) =>
    decimalMark === "," && NUMBER.test(text) ? text.replace(".", ",") : text;
  const sheet = collect(doc).find((s) => s.id === sheetId);
  if (!sheet) return "";
  const rows: string[][] = [];
  if (sheet.info.header) rows.push(sheet.columns.map((col) => escapeCsvValue(col.name ?? col.ref)));
  for (const rowId of sheet.rowIds) {
    const cells = sheet.rows.get(rowId);
    rows.push(
      sheet.columns.map((col) => {
        const raw = cells?.get(col.colId) ?? "";
        if (raw.startsWith("=")) {
          const value = formulaValue(sheetId, col.ref, rowId);
          const text = escapeCsvValue(valueText(value));
          return typeof value === "number" ? mark(text) : text;
        }
        if (raw.startsWith("'")) return escapeCsvValue(raw.slice(1));
        if (raw === "true" || raw === "false") return raw.toUpperCase();
        return TEXT_TYPES.has(col.type ?? "") ? escapeCsvValue(raw) : mark(escapeCsvValue(raw));
      }),
    );
  }
  return `${bom ? "\uFEFF" : ""}${serializeCsv(rows, { delimiter, eol: "\r\n" })}`;
}
