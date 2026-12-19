/**
 * How many tiles the call grid's first screen holds before it scrolls
 * (#2815), from the stage's own size. Matches `meet-workspace.css`: a narrow stage
 * (portrait phone) is two columns of rows at least 8.5rem tall; a wider stage
 * lays tiles out at 16:10, in the columns that give the largest tile.
 */
export const MEET_GRID_FIT = {
  /** Gap between tiles (CSS px), `.meet-call-stage__grid` gap. */
  gapPx: 12,
  /** Below this stage width the grid is two columns (container query 40rem). */
  narrowMaxPx: 640,
  /** Row height floor of the two-column grid (8.5rem). */
  narrowRowPx: 136,
  /** Narrowest tile outside the two-column grid: smaller faces scroll in instead. */
  minTileWidthPx: 160,
  /** Tile height over width outside the two-column grid. */
  tileAspect: 10 / 16,
  /** Most tiles a first screen is ever measured for. */
  maxTiles: 25,
} as const;

export type MeetStageSize = { width: number; height: number };

function rowsFit(rows: number, rowPx: number, height: number): boolean {
  return rows * rowPx + (rows - 1) * MEET_GRID_FIT.gapPx <= height + 1;
}

/**
 * The widest tile `columns` columns give on this stage: the column width,
 * capped so that every row fits the stage height at 16:10 (CSS caps a tile
 * of the first screen the same way, `meet-call-scroll-grid.css`).
 */
function tileWidthFor(tiles: number, columns: number, size: MeetStageSize): number {
  const { gapPx, tileAspect } = MEET_GRID_FIT;
  const rows = Math.ceil(tiles / columns);
  const byWidth = (size.width - gapPx * (columns - 1)) / columns;
  const byHeight = (size.height - gapPx * (rows - 1)) / rows / tileAspect;
  return Math.min(byWidth, byHeight);
}

/**
 * Columns for a first screen of `tiles` tiles, and whether its tiles stay at
 * least the minimum width without scrolling. A portrait stage is
 * two columns; a wider stage takes the column count that gives the largest
 * tile, so a short landscape stage gets more columns and the first screen
 * never runs off the bottom.
 */
export function meetGridColumnsFor(
  tiles: number,
  size: MeetStageSize,
): { columns: number; fits: boolean } {
  const { narrowMaxPx, narrowRowPx, minTileWidthPx } = MEET_GRID_FIT;
  if (tiles <= 1) return { columns: 1, fits: true };
  if (size.width < narrowMaxPx) {
    // Two people stack in one column; more go two across (portrait).
    const columns = tiles === 2 ? 1 : 2;
    return { columns, fits: rowsFit(Math.ceil(tiles / columns), narrowRowPx, size.height) };
  }
  let best = { columns: 1, width: tileWidthFor(tiles, 1, size) };
  for (let columns = 2; columns <= tiles; columns += 1) {
    const width = tileWidthFor(tiles, columns, size);
    if (width > best.width) best = { columns, width };
  }
  return { columns: best.columns, fits: best.width >= minTileWidthPx };
}

/**
 * Remote tiles that fit on the first screen next to the self tile. At least
 * one; a stage not measured yet (0 × 0) limits nothing.
 */
export function meetRemoteTilesThatFit(size: MeetStageSize): number {
  if (size.width <= 0 || size.height <= 0) return MEET_GRID_FIT.maxTiles;
  for (let remotes = MEET_GRID_FIT.maxTiles - 1; remotes > 1; remotes -= 1) {
    if (meetGridColumnsFor(remotes + 1, size).fits) return remotes;
  }
  return 1;
}
