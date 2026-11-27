import { evaluateCell } from "./mock-formula";
import type { CellRange, Sheet } from "./workbook-types";

/** Above this many cells the footer skips the sum (a whole-sheet select stays instant). */
export const SELECTION_STATS_MAX_CELLS = 50_000;

export type SelectionStats = { count: number; sum: number; average: number } | null;

/** Sum, average and count of the numbers in a range; null for a single cell or no numbers. */
export function selectionStats(sheet: Sheet, range: CellRange): SelectionStats {
  const rows = range.end.row - range.start.row + 1;
  const cols = range.end.col - range.start.col + 1;
  if (rows * cols < 2 || rows * cols > SELECTION_STATS_MAX_CELLS) return null;
  let count = 0;
  let sum = 0;
  for (let row = range.start.row; row <= range.end.row; row += 1) {
    for (let col = range.start.col; col <= range.end.col; col += 1) {
      const value = evaluateCell(sheet, row, col);
      if (typeof value === "number") {
        count += 1;
        sum += value;
      }
    }
  }
  return count === 0 ? null : { count, sum, average: sum / count };
}
