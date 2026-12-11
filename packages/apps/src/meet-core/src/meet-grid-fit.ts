import { meetCallGridColumns } from "@/meet-core/src/meet-call-spotlight";

/**
 * How many tiles a grid page holds without scrolling inside the page (#2815),
 * from the stage's own size. Matches `meet-workspace.css`: a narrow stage
 * (portrait phone) is two columns of rows at least 8.5rem tall; a wider stage
 * lays tiles out at 16:10 in the column count of `meetCallGridColumns`, and a
 * short wide stage (landscape phone) may take one more column to fit a row.
 */
export const MEET_GRID_FIT = {
  /** Gap between tiles (CSS px), `.meet-call-stage__grid` gap. */
  gapPx: 12,
  /** Below this stage width the grid is two columns (container query 40rem). */
  narrowMaxPx: 640,
  /** Row height floor of the two-column grid (8.5rem). */
  narrowRowPx: 136,
  /** Narrowest tile outside the two-column grid: smaller faces are not worth a page slot. */
  minTileWidthPx: 160,
  /** Tile height over width outside the two-column grid. */
  tileAspect: 10 / 16,
  /** Most tiles a page is ever measured for. */
  maxTiles: 25,
} as const;

export type MeetStageSize = { width: number; height: number };

function rowsFit(rows: number, rowPx: number, height: number): boolean {
  return rows * rowPx + (rows - 1) * MEET_GRID_FIT.gapPx <= height + 1;
}

/**
 * Columns for a page of `tiles` tiles, and whether they fit the stage
 * without scrolling inside the page.
 */
export function meetGridColumnsFor(
  tiles: number,
  size: MeetStageSize,
): { columns: number; fits: boolean } {
  const { gapPx, narrowMaxPx, narrowRowPx, tileAspect, minTileWidthPx } = MEET_GRID_FIT;
  if (tiles <= 1) return { columns: 1, fits: true };
  if (size.width < narrowMaxPx) {
    // Two people stack in one column; more go two across (portrait).
    const columns = tiles === 2 ? 1 : 2;
    return { columns, fits: rowsFit(Math.ceil(tiles / columns), narrowRowPx, size.height) };
  }
  const base = meetCallGridColumns(tiles);
  // Landscape may take one more column to keep the page on screen.
  for (let columns = base; columns <= Math.min(tiles, base + 1); columns += 1) {
    const tileWidth = (size.width - gapPx * (columns - 1)) / columns;
    if (tileWidth < minTileWidthPx) break;
    if (rowsFit(Math.ceil(tiles / columns), tileWidth * tileAspect, size.height)) {
      return { columns, fits: true };
    }
  }
  return { columns: base, fits: false };
}

/**
 * Remote tiles that fit on the first page next to the self tile. At least
 * one; a stage not measured yet (0 × 0) limits nothing.
 */
export function meetRemoteTilesThatFit(size: MeetStageSize): number {
  if (size.width <= 0 || size.height <= 0) return MEET_GRID_FIT.maxTiles;
  for (let remotes = MEET_GRID_FIT.maxTiles - 1; remotes > 1; remotes -= 1) {
    if (meetGridColumnsFor(remotes + 1, size).fits) return remotes;
  }
  return 1;
}
