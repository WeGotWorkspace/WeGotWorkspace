// Print a sheet (#2659): a plain HTML table in a hidden frame, so the live grid (virtualised,
// with presence and comment dots) never has to be printed. Colours, bold, number formats and
// borders come from the same data the grid draws; comment dots and presence never enter it.
import {
  createPrintFrame,
  createPrintSlot,
  NO_FRAME_DOCUMENT,
  removePrintFrame,
  settleFrame,
  type BuildPrintFrame,
} from "@/lib/print/print-frame";
import { isCellError, type Value } from "./formula/eval";
import { DEFAULT_W, showValue } from "./grid/grid-shared";
import { conditionalLook, type StyleCtx } from "./grid/style-formula";
import { cellColumn, type CellMetaMap } from "./model/cell-meta";
import type { MergeRange } from "./model/merges";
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
  /** Leave out the rows the person's filter hides (#2654); off prints every row. */
  applyFilter: boolean;
};

export const defaultPrintOptions: PrintOptions = {
  pageSize: "a4",
  orientation: "portrait",
  fitToWidth: true,
  skipHidden: true,
  applyFilter: true,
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
  /** Rows the person's filter hides, by id (#2654). */
  filteredRows?: ReadonlySet<string>;
  /** A cell's own type and format (spec §3.7), keyed `rowId:colId`. */
  cellMeta?: CellMetaMap;
  /** Merged ranges by position in `rowIds` and `columns` (hidden ones included). */
  merges?: readonly MergeRange[];
  /** For conditional colours and flags (a column's `IF(...)` rules). */
  styleCtx?: StyleCtx;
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
  if (look?.strikethrough) out.push("s");
  if (look?.wrap) out.push("w");
  if (look?.border) out.push("bd");
  if (look?.align === "left" || look?.align === "center" || look?.align === "right")
    out.push(`a-${look.align}`);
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
  const skipped = [
    ...(options.skipHidden ? (sheet.hiddenRows ?? []) : []),
    ...(options.applyFilter ? (sheet.filteredRows ?? []) : []),
  ];
  const hiddenRows = skipped.length > 0 ? new Set(skipped) : undefined;
  // Positions (in the sheet's own order) that print; merges and cell types read by position.
  const colAt = sheet.columns
    .map((col, c) => (options.skipHidden && isHiddenColumn(col) ? -1 : c))
    .filter((c) => c >= 0);
  const columns = colAt.map((c) => sheet.columns[c]!);
  const rowAt = sheet.rowIds.map((id, r) => (hiddenRows?.has(id) ? -1 : r)).filter((r) => r >= 0);
  const frozen = Math.min(sheet.frozenRows, rowAt.filter((r) => r < sheet.frozenRows).length);
  const scale = fitScale(columns, options);
  const widthPx = Math.round(printColumnsWidth(columns));
  const merges = sheet.merges ?? [];

  /** One cell of the table; `span` is set on the first printed cell of a merge. */
  const cell = (r: number, c: number, span?: { rows: number; cols: number }) => {
    const rowId = sheet.rowIds[r]!;
    const own = sheet.cellMeta?.[`${rowId}:${sheet.columns[c]!.colId}`];
    const base = sheet.columns[c]!;
    const col = cellColumn(base, own);
    const value = sheet.value(base, rowId);
    const ownStyle = sheet.cellStyles[`${rowId}:${base.colId}`] as CellStyle | undefined;
    const staticLook = ownStyle ? { ...col.style, ...ownStyle } : col.style;
    const look = sheet.styleCtx
      ? conditionalLook(col, staticLook, { ...sheet.styleCtx, currentRow: rowId })
      : staticLook;
    const isCheck =
      col.type === "boolean" &&
      (value === true || value === false || value === undefined || value === "");
    const text = isCheck
      ? value === true
        ? "\u2611"
        : "\u2610"
      : value === undefined || value === ""
        ? ""
        : showValue(value, col);
    const cls = [cellClasses(look, value), isCheck ? "chk" : ""].filter(Boolean).join(" ");
    const spans = span
      ? `${span.rows > 1 ? ` rowspan="${span.rows}"` : ""}${span.cols > 1 ? ` colspan="${span.cols}"` : ""}`
      : "";
    return `<td${cls ? ` class="${cls}"` : ""}${spans}${cellStyleAttr(look)}>${escapeHtml(text)}</td>`;
  };

  /** The rows of one section (header or body), merges cut at its edge. */
  const section = (rows: number[]) => {
    const inSection = new Set(rows);
    return rows
      .map((r) => {
        const tds: string[] = [];
        for (const c of colAt) {
          const m = merges.find((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
          if (!m) {
            tds.push(cell(r, c));
            continue;
          }
          const mr = rows.filter((x) => x >= m.r1 && x <= m.r2 && inSection.has(x));
          const mc = colAt.filter((x) => x >= m.c1 && x <= m.c2);
          if (r !== mr[0] || c !== mc[0]) continue;
          // The merge's value and look come from its top-left cell, hidden or not.
          const top = cell(m.r1, m.c1, { rows: mr.length, cols: mc.length });
          tds.push(top);
        }
        return `<tr>${tds.join("")}</tr>`;
      })
      .join("");
  };

  const colgroup = columns.map((col) => `<col style="width:${col.width ?? DEFAULT_W}px">`).join("");
  const names = columns.map((col) => `<th>${escapeHtml(col.name ?? col.ref)}</th>`).join("");
  // `thead` repeats on every page; the frozen data rows ride along as part of it.
  const head = `<thead><tr>${names}</tr>${section(rowAt.slice(0, frozen))}</thead>`;
  const body = `<tbody>${section(rowAt.slice(frozen))}</tbody>`;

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
td.b { font-weight: 600; } td.s { text-decoration: line-through; } td.w { white-space: pre-wrap; overflow-wrap: anywhere; text-overflow: clip; } td.chk { text-align: center; } td.i { font-style: italic; } td.u { text-decoration: underline; } td.u.s { text-decoration: underline line-through; }
td.bd { outline: 1px solid currentColor; outline-offset: -1px; }
td.a-left { text-align: left; } td.a-center { text-align: center; } td.a-right { text-align: right; }
</style></head><body><table>${colgroup}${head}${body}</table></body></html>`;
}

/** What makes a prepared frame still the right one: the sheet's content and the options. */
export type PrintKey = {
  sheetId: string;
  /** The file name: the document title, which is the default PDF name. */
  title: string;
  version: number;
  options: PrintOptions;
};

const sameKey = (a: PrintKey, b: PrintKey) =>
  a.sheetId === b.sheetId &&
  a.title === b.title &&
  a.version === b.version &&
  a.options.pageSize === b.options.pageSize &&
  a.options.orientation === b.options.orientation &&
  a.options.fitToWidth === b.options.fitToWidth &&
  a.options.skipHidden === b.options.skipHidden &&
  a.options.applyFilter === b.options.applyFilter;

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
    if (made.frame.isConnected && !cancelled()) return made.frame;
    removePrintFrame(made.frame);
    return null;
  };
