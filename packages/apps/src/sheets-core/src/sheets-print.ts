// Print a sheet (#2659): a plain HTML table in a hidden frame, so the live grid (virtualised,
// with presence and comment dots) never has to be printed. Colours, bold, number formats and
// borders come from the same data the grid draws; comment dots and presence never enter it.
import {
  createPrintFrame,
  createPrintSlot,
  NO_FRAME_DOCUMENT,
  settleFrame,
  type BuildPrintFrame,
} from "@/lib/print/print-frame";
import { isCellError, type Value } from "./formula/eval";
import { DEFAULT_W, showValue } from "./grid/grid-shared";
import type { CellStyle, SheetColumn } from "./model/view";

export type PrintPageSize = "a4" | "a3" | "letter" | "legal";
export type PrintOrientation = "portrait" | "landscape";

export type PrintOptions = {
  pageSize: PrintPageSize;
  orientation: PrintOrientation;
  /** Shrink a wide sheet so every column fits the page width (never enlarges). */
  fitToWidth: boolean;
  /** Leave hidden columns and rows out (#2657); off prints them like any other. */
  skipHidden: boolean;
};

export const defaultPrintOptions: PrintOptions = {
  pageSize: "a4",
  orientation: "portrait",
  fitToWidth: true,
  skipHidden: true,
};

/** Above this many rows the dialog warns first: a long sheet prints as many pages. */
export const PRINT_WARN_ROWS = 3000;

/** Page width in CSS px at 96 dpi (portrait) and the margin we print with (10 mm). */
const PAGE_MM: Record<PrintPageSize, [number, number]> = {
  a4: [210, 297],
  a3: [297, 420],
  letter: [215.9, 279.4],
  legal: [215.9, 355.6],
};
const MARGIN_MM = 10;
const MM_PX = 96 / 25.4;

export type PrintSheet = {
  title: string;
  columns: SheetColumn[];
  rowIds: string[];
  /** Frozen data rows: they join the column names as the header that repeats on each page. */
  frozenRows: number;
  value: (col: SheetColumn, rowId: string) => Value | undefined;
  /** Cell style overrides, keyed `rowId:colId`. */
  cellStyles: Record<string, Record<string, unknown>>;
  /**
   * Hidden columns and rows stay out of the print. The column `hidden` flag is the spec's
   * (§3.3); rows hide by id.
   */
  hiddenRows?: ReadonlySet<string>;
};

export const isHiddenColumn = (col: SheetColumn): boolean => col.hidden === true;

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function cellClasses(look: CellStyle | undefined, value: Value | undefined): string {
  const out: string[] = [];
  if (typeof value === "number") out.push("num");
  if (value !== undefined && isCellError(value)) out.push("err");
  if (look?.bold) out.push("b");
  if (look?.italic) out.push("i");
  if (look?.underline) out.push("u");
  if (look?.border) out.push("bd");
  if (look?.align) out.push(`a-${look.align}`);
  return out.join(" ");
}

function cellStyleAttr(look: CellStyle | undefined): string {
  const css: string[] = [];
  if (look?.fill && HEX.test(look.fill)) css.push(`background-color:${look.fill}`);
  if (look?.color && HEX.test(look.color)) css.push(`color:${look.color}`);
  return css.length ? ` style="${css.join(";")}"` : "";
}

/** Total width of the printed columns in CSS px. */
export function printColumnsWidth(columns: SheetColumn[]): number {
  return columns.reduce((sum, col) => sum + (col.width ?? DEFAULT_W), 0);
}

/** Scale for fit-to-width: 1 when the columns already fit (a sheet is never enlarged). */
export function fitScale(columns: SheetColumn[], options: PrintOptions): number {
  if (!options.fitToWidth) return 1;
  const [w, h] = PAGE_MM[options.pageSize];
  const pageW = options.orientation === "landscape" ? h : w;
  const avail = (pageW - 2 * MARGIN_MM) * MM_PX;
  const total = printColumnsWidth(columns);
  return total > avail && total > 0 ? Math.floor((avail / total) * 1000) / 1000 : 1;
}

/** The whole print document. Pure: tested without a browser. */
export function buildPrintHtml(sheet: PrintSheet, options: PrintOptions): string {
  const columns = options.skipHidden
    ? sheet.columns.filter((col) => !isHiddenColumn(col))
    : sheet.columns;
  const hidden = options.skipHidden ? sheet.hiddenRows : undefined;
  const rowIds = hidden ? sheet.rowIds.filter((id) => !hidden.has(id)) : sheet.rowIds;
  const frozen = Math.min(
    sheet.frozenRows,
    sheet.rowIds.slice(0, sheet.frozenRows).filter((id) => !hidden?.has(id)).length,
  );
  const scale = fitScale(columns, options);
  const widthPx = Math.round(printColumnsWidth(columns));

  const cell = (rowId: string, col: SheetColumn) => {
    const value = sheet.value(col, rowId);
    const own = sheet.cellStyles[`${rowId}:${col.colId}`] as CellStyle | undefined;
    const look = own ? { ...col.style, ...own } : col.style;
    const text = value === undefined || value === "" ? "" : showValue(value, col);
    const cls = cellClasses(look, value);
    return `<td${cls ? ` class="${cls}"` : ""}${cellStyleAttr(look)}>${escapeHtml(text)}</td>`;
  };
  const row = (rowId: string) => `<tr>${columns.map((col) => cell(rowId, col)).join("")}</tr>`;

  const colgroup = columns.map((col) => `<col style="width:${col.width ?? DEFAULT_W}px">`).join("");
  const names = columns.map((col) => `<th>${escapeHtml(col.name ?? col.ref)}</th>`).join("");
  // `thead` repeats on every page; the frozen data rows ride along as part of it.
  const head = `<thead><tr>${names}</tr>${rowIds.slice(0, frozen).map(row).join("")}</thead>`;
  const body = `<tbody>${rowIds.slice(frozen).map(row).join("")}</tbody>`;

  const size = `${options.pageSize === "letter" ? "letter" : options.pageSize} ${options.orientation}`;
  const title = sheet.title.trim();
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
@page { size: ${size}; margin: ${MARGIN_MM}mm; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #fff; color: #111; font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
table { border-collapse: collapse; table-layout: fixed; width: ${widthPx}px; ${scale < 1 ? `zoom: ${scale};` : ""} }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { border: 1px solid #d4d4d8; padding: 2px 6px; height: 22px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
th { background: #f4f4f5; font-weight: 600; border-color: #a1a1aa; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
td.err { text-align: center; color: #b91c1c; }
td.b { font-weight: 600; } td.i { font-style: italic; } td.u { text-decoration: underline; }
td.bd { outline: 1px solid currentColor; outline-offset: -1px; }
td.a-left { text-align: left; } td.a-center { text-align: center; } td.a-right { text-align: right; }
</style></head><body><table>${colgroup}${head}${body}</table></body></html>`;
}

/** What makes a prepared frame still the right one: the sheet's content and the options. */
export type PrintKey = { sheetId: string; version: number; options: PrintOptions };

const sameKey = (a: PrintKey, b: PrintKey) =>
  a.sheetId === b.sheetId &&
  a.version === b.version &&
  a.options.pageSize === b.options.pageSize &&
  a.options.orientation === b.options.orientation &&
  a.options.fitToWidth === b.options.fitToWidth &&
  a.options.skipHidden === b.options.skipHidden;

/** One slot for Sheets: the frame is built when the dialog opens, printed in the tap. */
export const printSlot = createPrintSlot<PrintKey>(sameKey);

/** Builds the hidden frame for `html` (`html` is made lazily: only if still wanted). */
export const frameBuilder =
  (makeHtml: () => string): BuildPrintFrame =>
  async (cancelled) => {
    if (cancelled()) return null;
    const made = createPrintFrame(makeHtml());
    if (made === NO_FRAME_DOCUMENT) return NO_FRAME_DOCUMENT;
    await settleFrame(made.doc, made.win);
    return made.frame.isConnected && !cancelled() ? made.frame : null;
  };
