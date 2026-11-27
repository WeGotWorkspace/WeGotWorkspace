import { useSyncExternalStore } from "react";
import type {
  CellRange,
  CellStyle,
  Sheet,
  SheetColumn,
  Workbook,
  WorkbookMeta,
} from "./workbook-types";

export type SheetPatch = Partial<
  Pick<Sheet, "name" | "ref" | "header" | "frozenRows" | "tabColor">
>;
export type ColumnPatch = Partial<Omit<SheetColumn, "id">>;

/**
 * Everything the Sheets UI reads and does to a workbook. The mock below keeps it in
 * memory; the real model (#2434, Yjs ops), engine (#2436, values) and collab shape
 * (#2437) plug in behind the same seam. Every method is one user gesture (one undo step
 * later). Positions are data-row numbers (row 1 = first data row) and column indexes;
 * the real ops resolve them to ids inside their transaction.
 */
export type SheetsWorkbookSource = {
  subscribe(listener: () => void): () => void;
  /** Immutable snapshot; a new object after every change. */
  getSnapshot(): Workbook;

  updateMeta(patch: Partial<WorkbookMeta>): void;

  /** Adds an empty sheet after the last one and returns its id. */
  addSheet(): string;
  updateSheet(sheetId: string, patch: SheetPatch): void;
  moveSheet(sheetId: string, toIndex: number): void;
  deleteSheet(sheetId: string): void;

  updateColumn(sheetId: string, colId: string, patch: ColumnPatch): void;
  insertColumns(sheetId: string, at: number, count: number): void;
  deleteColumns(sheetId: string, from: number, count: number): void;

  insertRows(sheetId: string, at: number, count: number): void;
  deleteRows(sheetId: string, from: number, count: number): void;

  setCell(sheetId: string, row: number, col: number, raw: string): void;
  clearRange(sheetId: string, range: CellRange): void;
  /** Cell overrides (spec §3.7) for every cell of the range; `undefined` fields are removed. */
  setCellStyle(sheetId: string, range: CellRange, patch: CellStyle): void;
};

/** Subscribe a component to a workbook source. */
export function useWorkbook(source: SheetsWorkbookSource): Workbook {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
}
