/**
 * The workbook as the Sheets UI sees it: the YCSV frontmatter (spec §3) plus the CSV
 * bodies, already split per sheet. This is a view type, not the Yjs layout: the real
 * model (#2434) keeps row and column ids in Yjs and hands the grid a `SheetView`; the
 * mock store below fills the same shape from memory.
 *
 * Row numbering follows the spec: the header is row 0, data rows count from 1, and the
 * number the grid shows is the number a formula uses (`totaal3`).
 */

/** YCSV column types (spec §5). */
export const COLUMN_TYPES = [
  "string",
  "number",
  "currency",
  "percent",
  "date",
  "time",
  "datetime",
  "boolean",
] as const;

export type ColumnType = (typeof COLUMN_TYPES)[number];

export type DateStyle = "full" | "long" | "medium" | "short";

/** `Intl` options a column may carry beside its type (spec §6). */
export type ColumnFormat = {
  currency?: string;
  locale?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  dateStyle?: DateStyle;
  timeStyle?: DateStyle;
};

export type CellAlign = "left" | "center" | "right";

/** Static style fields (spec §3.3.1). Conditional formulas come with the engine. */
export type CellStyle = {
  bold?: boolean;
  italic?: boolean;
  align?: CellAlign;
};

/** Column validation (spec §3.3.2). */
export type ColumnValidation = {
  required?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  /** Allowed values; renders as a dropdown later. */
  list?: string[];
  /** ECMAScript regex the value must match. */
  pattern?: string;
};

export type SheetColumn = {
  /** Stable id (the model's `c` + base36). Never shown. */
  id: string;
  /**
   * Header text (row 0) when the sheet has a header; the display name otherwise.
   * The ref in formulas is this text unless {@link ref} overrides it (spec §4.4).
   */
  name: string;
  /** Explicit `columns[].ref`; empty means "the header text". */
  ref?: string;
  type: ColumnType;
  format: ColumnFormat;
  style: CellStyle;
  validate: ColumnValidation;
  /** CSS pixels; the grid default when unset. */
  width?: number;
};

export type Sheet = {
  id: string;
  /** Sheet ref used in cross-sheet references (`sheet1` by default). */
  ref: string;
  /** Display name; the ref when unset. */
  name: string;
  /** Whether the first CSV row is a header (row 0). */
  header: boolean;
  /** Hex colour of the sheet's tab / sidebar dot. */
  tabColor?: string;
  /** `freeze.rows`: frozen rows from the top, the header row included. */
  frozenRows: number;
  columns: SheetColumn[];
  /** Raw CSV text of every data row (row 1 first), one string per column. */
  rows: string[][];
  /** Cell overrides (spec §3.7), keyed by {@link cellKey}. */
  cellStyles: Record<string, CellStyle>;
};

export type WorkbookMeta = {
  /** Workbook title shown in the header (the file name without extension). */
  title: string;
  description?: string;
  author?: string;
  /** ISO date. */
  created?: string;
  /** Default locale for formatting; the browser's when unset. */
  locale?: string;
};

export type Workbook = {
  meta: WorkbookMeta;
  sheets: Sheet[];
};

/** A data cell position: `row` counts from 1 (row 0 is the header), `col` from 0. */
export type CellPosition = { row: number; col: number };

/** An inclusive rectangle of data cells. */
export type CellRange = { start: CellPosition; end: CellPosition };

export function cellKey(row: number, colId: string): string {
  return `${row}:${colId}`;
}
