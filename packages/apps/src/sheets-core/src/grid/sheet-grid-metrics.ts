import { listRowOffsets } from "@/workspace-list/src/workspace-list-window";
import type { Sheet } from "@/sheets-core/src/model/workbook-types";

/** Fixed row height in v1 (decision 6). Mirrors `--sheet-grid-row-height`. */
export const SHEET_ROW_HEIGHT = 28;
export const SHEET_HEADER_HEIGHT = 32;
export const SHEET_ROW_HEADER_WIDTH = 56;
export const SHEET_DEFAULT_COLUMN_WIDTH = 120;
/** Rows and columns this far outside the scrollport stay mounted. */
export const SHEET_OVERSCAN_PX = 320;
/** The row window moves in steps of this many rows (fewer re-renders while scrolling). */
export const SHEET_ROW_STEP = 8;

export type GridMetrics = {
  /** Data rows pinned under the header (`freeze.rows` minus the header row). */
  frozenDataRows: number;
  /** Left edge of each column, relative to the first column; last entry = total width. */
  colOffsets: Float64Array;
  /** Top of each body row (frozen rows excluded), relative to the body. */
  bodyRowOffsets: Float64Array;
  totalWidth: number;
  /** Height of the pinned block: header row plus frozen data rows. */
  stickyHeight: number;
  totalHeight: number;
};

export function frozenDataRows(sheet: Sheet): number {
  const pinned = sheet.header ? sheet.frozenRows - 1 : sheet.frozenRows;
  return Math.max(0, Math.min(sheet.rows.length, pinned));
}

export function gridMetrics(sheet: Sheet): GridMetrics {
  const frozen = frozenDataRows(sheet);
  const colOffsets = listRowOffsets(
    sheet.columns.map((column) => column.width ?? SHEET_DEFAULT_COLUMN_WIDTH),
  );
  const bodyRowOffsets = listRowOffsets(
    new Float64Array(sheet.rows.length - frozen).fill(SHEET_ROW_HEIGHT),
  );
  const stickyHeight = SHEET_HEADER_HEIGHT + frozen * SHEET_ROW_HEIGHT;
  const totalWidth = SHEET_ROW_HEADER_WIDTH + colOffsets[colOffsets.length - 1]!;
  const totalHeight = stickyHeight + bodyRowOffsets[bodyRowOffsets.length - 1]!;
  return {
    frozenDataRows: frozen,
    colOffsets,
    bodyRowOffsets,
    totalWidth,
    stickyHeight,
    totalHeight,
  };
}

/**
 * Scroll offsets that bring a cell fully into view, or null when it already is. Frozen
 * rows and the header are always in view; the row header column is sticky.
 */
export function scrollToReveal(
  metrics: GridMetrics,
  row: number,
  col: number,
  view: { scrollTop: number; scrollLeft: number; width: number; height: number },
): { top: number; left: number } | null {
  let { scrollTop: top, scrollLeft: left } = view;
  if (row > metrics.frozenDataRows) {
    const bodyIndex = row - 1 - metrics.frozenDataRows;
    const cellTop = metrics.bodyRowOffsets[bodyIndex]!;
    const visibleTop = top;
    const visibleBottom = top + view.height - metrics.stickyHeight;
    if (cellTop < visibleTop) top = cellTop;
    else if (cellTop + SHEET_ROW_HEIGHT > visibleBottom)
      top = cellTop + SHEET_ROW_HEIGHT - (view.height - metrics.stickyHeight);
  }
  const cellLeft = metrics.colOffsets[col] ?? 0;
  const cellRight = metrics.colOffsets[col + 1] ?? cellLeft;
  const visibleWidth = view.width - SHEET_ROW_HEADER_WIDTH;
  if (cellLeft < left) left = cellLeft;
  else if (cellRight > left + visibleWidth) left = cellRight - visibleWidth;
  top = Math.max(0, top);
  left = Math.max(0, left);
  return top === view.scrollTop && left === view.scrollLeft ? null : { top, left };
}
