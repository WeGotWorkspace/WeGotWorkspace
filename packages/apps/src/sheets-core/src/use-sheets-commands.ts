import { useMemo } from "react";
import type * as Y from "yjs";
import { isWholeCols, lastRange, type Selection } from "@/sheets-core/src/grid/selection";
import { markIsOn, styleWithFormatBarPatch } from "@/sheets-core/src/model/cond-format";
import { CELL_FORMAT_FIELDS, cellColumn } from "@/sheets-core/src/model/cell-meta";
import { patchCellMeta, readCellMeta } from "@/sheets-core/src/model/cell-meta-ops";
import {
  addConditionalRule,
  deleteColumns,
  deleteRows,
  insertColumns,
  insertRows,
  readCellStyles,
  setCellStyles,
  readFreeze,
  setFreeze,
  updateColumns,
  type ColumnPatch,
  type ConditionalRule,
  type SheetRef,
} from "@/sheets-core/src/model/ops";
import type { CellStyle, SheetColumn, SheetView } from "@/sheets-core/src/model/view";
import type { ColumnType } from "@/sheets-core/src/ycsv/types";

export type CellAlign = NonNullable<CellStyle["align"]>;

export type SheetsFormatState = {
  /** Column of the active cell, with the cell's own type and format on top of it. */
  column: SheetColumn | undefined;
  /** The active cell has its own type, not the column's. */
  ownType: boolean;
  /** The original formula of the active cell when Sheets cannot run it (it holds a value). */
  sourceFormula: string | undefined;
  /** Column style merged with the active cell's override. */
  style: CellStyle;
  /** Data rows under the header, and columns from the left, that stay while scrolling. */
  frozenRows: number;
  frozenColumns: number;
  /** Fixed fraction digits of the column, or undefined for automatic. */
  decimals: number | undefined;
  /** Active data row, 0-based (shown as +1). */
  activeRow: number;
  /** Rows and columns the selection covers (for "Delete 3 rows"). */
  rowSpan: number;
  colSpan: number;
  rowCount: number;
  columnCount: number;
};

export type SheetsCommands = {
  /** The selected cells' type; whole columns take it as the column's type. */
  setType: (type: ColumnType) => void;
  /** Cells go back to the type and format of their column. */
  clearCellType: () => void;
  changeDecimals: (delta: -1 | 1) => void;
  /** Fixed fraction digits; undefined is automatic. */
  setDecimals: (digits: number | undefined) => void;
  /** Type-specific format of the selected columns: currency, date and time style. */
  setFormat: (patch: { currency?: string; dateStyle?: string; timeStyle?: string }) => void;
  toggleStyle: (mark: "bold" | "italic" | "underline" | "strikethrough" | "border") => void;
  /** Background (`fill`) or text colour as hex; undefined removes it. */
  setColor: (field: "fill" | "color", hex: string | undefined) => void;
  align: (align: CellAlign) => void;
  /** Set the alignment; undefined goes back to the type default (numbers right). */
  setAlign: (align: CellAlign | undefined) => void;
  /** Conditional formatting: add a rule to the selected columns. */
  addRule: (rule: ConditionalRule) => void;
  freezeRows: (rows: number) => void;
  freezeColumns: (columns: number) => void;
  insertRows: (where: "above" | "below") => void;
  insertColumns: (where: "left" | "right") => void;
  deleteRows: () => void;
  deleteColumns: () => void;
};

/** Fraction digits the column shows now (the default Intl output when unset). */
function shownDigits(column: SheetColumn): number {
  if (column.maximumFractionDigits !== undefined) return column.maximumFractionDigits;
  if (column.minimumFractionDigits !== undefined) return column.minimumFractionDigits;
  if (column.type === "currency") return 2;
  return 0;
}

/**
 * Format-bar commands on the grid's selection, written to the workbook doc. Each command
 * is one transaction with origin "local", so ⌘Z in the grid undoes it like any edit.
 * Number formats belong to the column (YCSV keeps the type on `columns`), so they apply
 * to every column the selection touches. Bold, italic and alignment go to the column
 * style when whole columns are selected, and to cell overrides otherwise.
 */
export function useSheetsCommands(
  doc: Y.Doc,
  view: SheetView,
  selection: Selection,
  /** Re-read after every doc change (the hook's inputs are live objects). */
  version: number,
): { state: SheetsFormatState; commands: SheetsCommands } {
  const sheet: SheetRef = useMemo(() => ({ doc, id: view.id }), [doc, view.id]);
  const range = lastRange(selection);
  const { r: activeR, c: activeC } = selection.active;

  const state = useMemo<SheetsFormatState>(() => {
    const column = view.columns[activeC];
    const rowId = view.rowIds[activeR];
    const key = column && rowId ? `${rowId}:${column.colId}` : "";
    const override = key ? (readCellStyles(sheet)[key] as CellStyle | undefined) : undefined;
    const own = key ? readCellMeta(sheet)[key] : undefined;
    const seen = column ? cellColumn(column, own) : column;
    const freeze = readFreeze(view.meta);
    return {
      column: seen,
      ownType: own?.type !== undefined,
      sourceFormula: typeof own?.source_formula === "string" ? own.source_formula : undefined,
      style: { ...column?.style, ...override },
      frozenRows: freeze.rows,
      frozenColumns: freeze.columns,
      decimals: seen?.maximumFractionDigits ?? seen?.minimumFractionDigits,
      activeRow: activeR,
      rowSpan: range.r2 - range.r1 + 1,
      colSpan: range.c2 - range.c1 + 1,
      rowCount: view.rowIds.length,
      columnCount: view.columns.length,
    };
    // `version` stands in for the doc's contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeC, activeR, range.r1, range.r2, range.c1, range.c2, sheet, view, version]);

  const commands = useMemo<SheetsCommands>(() => {
    const bounds = { rows: view.rowIds.length, cols: view.columns.length };
    const selectedColumns = () =>
      view.columns
        .slice(range.c1, range.c2 + 1)
        .filter((column): column is SheetColumn => Boolean(column));
    const eachColumn = (patch: (column: SheetColumn) => ColumnPatch) => {
      const columns = selectedColumns();
      const byId = new Map(columns.map((column) => [column.colId, column]));
      updateColumns(
        sheet,
        columns.map((column) => column.colId),
        (colId) => patch(byId.get(colId) as SheetColumn),
      );
    };
    const selectedCells = () => {
      const cells: { rowId: string; colId: string }[] = [];
      for (const part of selection.ranges)
        for (let r = part.r1; r <= part.r2; r += 1)
          for (let c = part.c1; c <= part.c2; c += 1) {
            const rowId = view.rowIds[r];
            const colId = view.columns[c]?.colId;
            if (rowId && colId) cells.push({ rowId, colId });
          }
      return cells;
    };
    const applyStyle = (patch: Record<string, unknown>) => {
      if (isWholeCols(range, bounds)) {
        eachColumn((column) => {
          // Start from the style as written: a conditional formula is not in `column.style`.
          const style = styleWithFormatBarPatch(
            { ...column.style, ...column.rawStyle },
            column.ref,
            patch,
          );
          return { rest: { style } };
        });
      } else setCellStyles(sheet, selectedCells(), patch);
    };
    const wholeCols = isWholeCols(range, bounds);
    const colById = new Map(view.columns.map((column) => [column.colId, column]));
    /** The column as one selected cell has it now, its own overrides included. */
    const seenAt = (cell: { rowId: string; colId: string }) =>
      cellColumn(
        colById.get(cell.colId) as SheetColumn,
        readCellMeta(sheet)[`${cell.rowId}:${cell.colId}`],
      );
    return {
      setType: (type) =>
        wholeCols
          ? eachColumn((column) => ({
              type,
              rest: type === "currency" && !column.currency ? { currency: "EUR" } : {},
            }))
          : patchCellMeta(
              sheet,
              selectedCells(),
              (cell) => ({
                type,
                ...(type === "currency" ? { currency: seenAt(cell).currency ?? "EUR" } : null),
              }),
              { replaceFormat: true },
            ),
      clearCellType: () =>
        patchCellMeta(
          sheet,
          selectedCells(),
          Object.fromEntries(CELL_FORMAT_FIELDS.map((field) => [field, undefined])),
        ),
      changeDecimals: (delta) =>
        wholeCols
          ? eachColumn((column) => {
              const digits = Math.max(0, Math.min(10, shownDigits(column) + delta));
              const type = !column.type || column.type === "string" ? "number" : column.type;
              return {
                type,
                rest: { minimumFractionDigits: digits, maximumFractionDigits: digits },
              };
            })
          : patchCellMeta(sheet, selectedCells(), (cell) => {
              const seen = seenAt(cell);
              const digits = Math.max(0, Math.min(10, shownDigits(seen) + delta));
              const type = !seen.type || seen.type === "string" ? "number" : seen.type;
              return {
                type,
                minimumFractionDigits: digits,
                maximumFractionDigits: digits,
                // A cell that takes a type of its own starts from that type's defaults.
                ...(type === "currency" ? { currency: seen.currency ?? "EUR" } : null),
              };
            }),
      setDecimals: (digits) =>
        eachColumn(() => ({
          rest: {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
          },
        })),
      setFormat: (patch) => eachColumn(() => ({ rest: patch })),
      toggleStyle: (mark) => {
        const formulas = state.column?.styleFormulas as Record<string, unknown> | undefined;
        const on =
          Boolean(state.style[mark]) || markIsOn(formulas?.[mark], state.column?.ref ?? "");
        applyStyle({ [mark]: on ? undefined : true });
      },
      align: (align) => applyStyle({ align: state.style.align === align ? undefined : align }),
      setAlign: (align) => applyStyle({ align }),
      setColor: (field, hex) => applyStyle({ [field]: hex }),
      addRule: (rule) =>
        addConditionalRule(
          sheet,
          selectedColumns().map((column) => column.colId),
          rule,
        ),
      freezeRows: (rows) => setFreeze(sheet, { rows }),
      freezeColumns: (columns) => setFreeze(sheet, { columns }),
      insertRows: (where) => void insertRows(sheet, where === "above" ? range.r1 : range.r2 + 1, 1),
      insertColumns: (where) =>
        void insertColumns(sheet, where === "left" ? range.c1 : range.c2 + 1, 1),
      deleteRows: () => {
        if (state.rowSpan >= bounds.rows) return;
        deleteRows(
          sheet,
          Array.from({ length: state.rowSpan }, (_, i) => range.r1 + i),
        );
      },
      deleteColumns: () => {
        if (state.colSpan >= bounds.cols) return;
        deleteColumns(
          sheet,
          Array.from({ length: state.colSpan }, (_, i) => range.c1 + i),
        );
      },
    };
  }, [
    range,
    selection.ranges,
    sheet,
    state.colSpan,
    state.column,
    state.rowSpan,
    state.style,
    view,
  ]);

  return { state, commands };
}
