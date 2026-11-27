import { useCallback, useMemo, useState } from "react";
import { normalizeRange } from "@/sheets-core/src/model/cell-refs";
import type { CellPosition, CellRange } from "@/sheets-core/src/model/workbook-types";

/**
 * The cursor and the range of one sheet: `active` is the cell that has focus and takes
 * typing, `anchor`..`focus` the selected rectangle (Shift+arrows move `focus`).
 */
export type SheetSelection = {
  active: CellPosition;
  anchor: CellPosition;
  focus: CellPosition;
};

const ORIGIN: SheetSelection = {
  active: { row: 1, col: 0 },
  anchor: { row: 1, col: 0 },
  focus: { row: 1, col: 0 },
};

function clamp(position: CellPosition, rows: number, cols: number): CellPosition {
  return {
    row: Math.max(1, Math.min(Math.max(rows, 1), position.row)),
    col: Math.max(0, Math.min(Math.max(cols - 1, 0), position.col)),
  };
}

export type SheetSelectionApi = {
  selection: SheetSelection;
  range: CellRange;
  /** The selection spans whole columns (every data row). */
  wholeColumns: boolean;
  select: (position: CellPosition, extend?: boolean) => void;
  move: (rowDelta: number, colDelta: number, extend?: boolean) => void;
  selectColumns: (fromCol: number, toCol: number) => void;
  selectRows: (fromRow: number, toRow: number) => void;
};

/**
 * Selection per sheet: switching sheets and back restores where you were. Positions are
 * clamped to the sheet's size on every read, so deleting rows never leaves the cursor
 * outside the grid.
 */
export function useSheetSelection(
  sheetId: string,
  rowCount: number,
  colCount: number,
): SheetSelectionApi {
  const [bySheet, setBySheet] = useState<Record<string, SheetSelection>>({});
  const stored = bySheet[sheetId] ?? ORIGIN;
  const selection = useMemo(
    () => ({
      active: clamp(stored.active, rowCount, colCount),
      anchor: clamp(stored.anchor, rowCount, colCount),
      focus: clamp(stored.focus, rowCount, colCount),
    }),
    [colCount, rowCount, stored],
  );

  const write = useCallback(
    (update: (current: SheetSelection) => SheetSelection) =>
      setBySheet((all) => ({ ...all, [sheetId]: update(all[sheetId] ?? ORIGIN) })),
    [sheetId],
  );

  const select = useCallback(
    (position: CellPosition, extend = false) => {
      const next = clamp(position, rowCount, colCount);
      write((current) =>
        extend
          ? { active: current.active, anchor: current.anchor, focus: next }
          : { active: next, anchor: next, focus: next },
      );
    },
    [colCount, rowCount, write],
  );

  const move = useCallback(
    (rowDelta: number, colDelta: number, extend = false) => {
      write((current) => {
        const from = extend
          ? clamp(current.focus, rowCount, colCount)
          : clamp(current.active, rowCount, colCount);
        const next = clamp(
          { row: from.row + rowDelta, col: from.col + colDelta },
          rowCount,
          colCount,
        );
        return extend
          ? {
              active: clamp(current.active, rowCount, colCount),
              anchor: current.anchor,
              focus: next,
            }
          : { active: next, anchor: next, focus: next };
      });
    },
    [colCount, rowCount, write],
  );

  const selectColumns = useCallback(
    (fromCol: number, toCol: number) =>
      write((current) => ({
        active: { row: clamp(current.active, rowCount, colCount).row, col: fromCol },
        anchor: { row: 1, col: fromCol },
        focus: { row: Math.max(rowCount, 1), col: toCol },
      })),
    [colCount, rowCount, write],
  );

  const selectRows = useCallback(
    (fromRow: number, toRow: number) =>
      write(() => ({
        active: { row: fromRow, col: 0 },
        anchor: { row: fromRow, col: 0 },
        focus: { row: toRow, col: Math.max(colCount - 1, 0) },
      })),
    [colCount, write],
  );

  const range = useMemo(
    () => normalizeRange({ start: selection.anchor, end: selection.focus }),
    [selection.anchor, selection.focus],
  );
  const wholeColumns = rowCount > 0 && range.start.row === 1 && range.end.row === rowCount;

  return { selection, range, wholeColumns, select, move, selectColumns, selectRows };
}
