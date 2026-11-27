import { memo, type CSSProperties, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { defaultAlign, formatCellValue } from "@/sheets-core/src/model/cell-format";
import { evaluateCell } from "@/sheets-core/src/model/mock-formula";
import { cellKey, type Sheet } from "@/sheets-core/src/model/workbook-types";
import { SHEET_ROW_HEADER_WIDTH } from "./sheet-grid-metrics";

export type GridCellEditor = {
  col: number;
  draft: string;
  label: string;
  onDraftChange: (draft: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onBlur: () => void;
};

export type SheetGridRowProps = {
  sheet: Sheet;
  /** Data row number (1 = first data row). */
  row: number;
  /** Absolute top inside the body; omitted for frozen rows, which sit in flow. */
  top?: number;
  colStart: number;
  colEnd: number;
  /** A column outside the window that must still render (the active cell's). */
  pinnedCol: number | null;
  colOffsets: Float64Array;
  width: number;
  /** Column of the active cell when it is in this row. */
  activeCol: number | null;
  /** Selected columns in this row, inclusive, when the row is inside the range. */
  rangeFrom: number | null;
  rangeTo: number | null;
  /** The whole row is selected (row header highlight). */
  rowSelected: boolean;
  editor: GridCellEditor | null;
  locale?: string;
};

function SheetGridCell({
  sheet,
  row,
  col,
  left,
  width,
  active,
  selected,
  editor,
  locale,
}: {
  sheet: Sheet;
  row: number;
  col: number;
  left: number;
  width: number;
  active: boolean;
  selected: boolean;
  editor: GridCellEditor | null;
  locale?: string;
}) {
  const column = sheet.columns[col];
  const value = evaluateCell(sheet, row, col);
  const style = {
    ...column?.style,
    ...(column ? sheet.cellStyles[cellKey(row, column.id)] : undefined),
  };
  const align = style.align ?? defaultAlign(value, column);
  const isError = typeof value === "string" && value.startsWith("#");
  return (
    <div
      role="gridcell"
      aria-colindex={col + 2}
      aria-selected={selected}
      tabIndex={active ? 0 : -1}
      data-cell={`${row}:${col}`}
      className={cn(
        "sheet-grid__cell",
        active && "sheet-grid__cell--active",
        selected && "sheet-grid__cell--selected",
        style.bold && "sheet-grid__cell--bold",
        style.italic && "sheet-grid__cell--italic",
        isError && "sheet-grid__cell--error",
      )}
      data-align={align}
      style={{ left: left + SHEET_ROW_HEADER_WIDTH, width } as CSSProperties}
    >
      {editor ? (
        <input
          className="sheet-grid__editor"
          aria-label={editor.label}
          // The editor exists only while editing; it takes focus the moment it mounts.
          autoFocus
          value={editor.draft}
          spellCheck={false}
          onChange={(event) => editor.onDraftChange(event.target.value)}
          onKeyDown={editor.onKeyDown}
          onBlur={editor.onBlur}
        />
      ) : (
        <span className="sheet-grid__cell-text">{formatCellValue(value, column, locale)}</span>
      )}
    </div>
  );
}

/** One data row: the sticky row number, then the windowed cells. Memoised per row. */
export const SheetGridRow = memo(function SheetGridRow({
  sheet,
  row,
  top,
  colStart,
  colEnd,
  pinnedCol,
  colOffsets,
  width,
  activeCol,
  rangeFrom,
  rangeTo,
  rowSelected,
  editor,
  locale,
}: SheetGridRowProps) {
  const cols: number[] = [];
  if (pinnedCol !== null && pinnedCol < colStart) cols.push(pinnedCol);
  for (let col = colStart; col < colEnd; col += 1) cols.push(col);
  if (pinnedCol !== null && pinnedCol >= colEnd) cols.push(pinnedCol);
  return (
    <div
      role="row"
      aria-rowindex={row + 1}
      // aria-rowindex counts the header row; the row header cell says the grid's
      // own number (decision 14). axe 4.14 rejects aria-rowindextext, so no override.
      className={cn("sheet-grid__row", top !== undefined && "sheet-grid__row--body")}
      style={{ width, ...(top !== undefined ? { transform: `translateY(${top}px)` } : null) }}
    >
      <div
        role="rowheader"
        aria-colindex={1}
        data-row-header={row}
        className={cn(
          "sheet-grid__row-header",
          (rowSelected || activeCol !== null) && "sheet-grid__row-header--active",
        )}
      >
        {row}
      </div>
      {cols.map((col) => (
        <SheetGridCell
          key={col}
          sheet={sheet}
          row={row}
          col={col}
          left={colOffsets[col]!}
          width={colOffsets[col + 1]! - colOffsets[col]!}
          active={activeCol === col}
          selected={rangeFrom !== null && rangeTo !== null && col >= rangeFrom && col <= rangeTo}
          editor={editor && editor.col === col ? editor : null}
          locale={locale}
        />
      ))}
    </div>
  );
});
