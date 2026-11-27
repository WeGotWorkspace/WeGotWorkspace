import { useMemo } from "react";
import { shownFractionDigits } from "@/sheets-core/src/model/cell-format";
import type { SheetsWorkbookSource } from "@/sheets-core/src/model/workbook-source";
import {
  cellKey,
  type CellAlign,
  type CellStyle,
  type ColumnType,
  type Sheet,
  type SheetColumn,
} from "@/sheets-core/src/model/workbook-types";
import type { SheetSelectionApi } from "@/sheets-core/src/grid/use-sheet-selection";

export type SheetsFormatState = {
  /** Column of the active cell. */
  column: SheetColumn | undefined;
  /** Column style merged with the active cell's override. */
  style: CellStyle;
  frozenRows: number;
  activeRow: number;
  /** Rows and columns the selection covers (for "Delete 3 rows"). */
  rowSpan: number;
  colSpan: number;
};

export type SheetsCommands = {
  setType: (type: ColumnType) => void;
  togglePercent: () => void;
  changeDecimals: (delta: -1 | 1) => void;
  toggleStyle: (mark: "bold" | "italic") => void;
  align: (align: CellAlign) => void;
  freezeRows: (rows: number) => void;
  insertRows: (where: "above" | "below") => void;
  insertColumns: (where: "left" | "right") => void;
  deleteRows: () => void;
  deleteColumns: () => void;
};

/**
 * Format-bar commands on the current selection. Number formats belong to the column
 * (YCSV keeps the type on `columns`), so they apply to every column the selection
 * touches. Bold, italic and alignment apply to the column style when whole columns are
 * selected, and as cell overrides (spec §3.7) otherwise.
 */
export function useSheetsCommands(
  source: SheetsWorkbookSource,
  sheet: Sheet,
  selection: SheetSelectionApi,
): { state: SheetsFormatState; commands: SheetsCommands } {
  const { range, wholeColumns } = selection;
  const { active } = selection.selection;

  const state = useMemo<SheetsFormatState>(() => {
    const column = sheet.columns[active.col];
    const override = column ? sheet.cellStyles[cellKey(active.row, column.id)] : undefined;
    return {
      column,
      style: { ...column?.style, ...override },
      frozenRows: sheet.frozenRows,
      activeRow: active.row,
      rowSpan: range.end.row - range.start.row + 1,
      colSpan: range.end.col - range.start.col + 1,
    };
  }, [active.col, active.row, range, sheet]);

  const commands = useMemo<SheetsCommands>(() => {
    const selectedColumns = () => sheet.columns.slice(range.start.col, range.end.col + 1);
    const eachColumn = (patch: (column: SheetColumn) => Partial<SheetColumn>) => {
      for (const column of selectedColumns())
        source.updateColumn(sheet.id, column.id, patch(column));
    };
    const applyStyle = (patch: CellStyle) => {
      if (wholeColumns) eachColumn((column) => ({ style: { ...column.style, ...patch } }));
      else source.setCellStyle(sheet.id, range, patch);
    };
    return {
      setType: (type) => eachColumn(() => ({ type })),
      togglePercent: () =>
        eachColumn((column) => ({ type: column.type === "percent" ? "number" : "percent" })),
      changeDecimals: (delta) =>
        eachColumn((column) => {
          const digits = Math.max(0, Math.min(10, shownFractionDigits(column) + delta));
          const type = column.type === "string" ? "number" : column.type;
          return {
            type,
            format: {
              ...column.format,
              minimumFractionDigits: digits,
              maximumFractionDigits: digits,
            },
          };
        }),
      toggleStyle: (mark) => applyStyle({ [mark]: state.style[mark] ? undefined : true }),
      align: (align) => applyStyle({ align: state.style.align === align ? undefined : align }),
      freezeRows: (rows) => source.updateSheet(sheet.id, { frozenRows: rows }),
      insertRows: (where) =>
        source.insertRows(sheet.id, where === "above" ? range.start.row : range.end.row + 1, 1),
      insertColumns: (where) =>
        source.insertColumns(sheet.id, where === "left" ? range.start.col : range.end.col + 1, 1),
      deleteRows: () => source.deleteRows(sheet.id, range.start.row, state.rowSpan),
      deleteColumns: () => source.deleteColumns(sheet.id, range.start.col, state.colSpan),
    };
  }, [range, sheet, source, state.colSpan, state.rowSpan, state.style, wholeColumns]);

  return { state, commands };
}
