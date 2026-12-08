import { useEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import { readRowHeights, ROW_HEIGHTS, type CellStyleMap, type RowHeightMap } from "../model/ops";
import type { CellStyle, SheetColumn } from "../model/view";
import { showValue, textWidth } from "./grid-shared";
import { uniformGeometry, variableGeometry, type RowGeometry } from "./row-geometry";
import type { ValueLookup } from "./use-sheet-data";
import { wrapLines } from "./wrap-measure";

/** Line height and vertical padding of a wrapped cell at zoom 1 (see `.sx-cell.is-wrap`). */
export const WRAP_LINE_H = 20;
export const WRAP_PAD_Y = 8;
/** Horizontal room a cell's text loses to padding and the right border. */
export const CELL_TEXT_INSET = 25;

const lineCache = new Map<string, number>();

function cachedLines(text: string, width: number, font: string): number {
  const key = `${font}|${width}|${text}`;
  const hit = lineCache.get(key);
  if (hit !== undefined) return hit;
  const lines = wrapLines(text, width, (t) => textWidth(t, font));
  if (lineCache.size > 20_000) lineCache.clear();
  lineCache.set(key, lines);
  return lines;
}

export function fontFor(look: CellStyle | undefined, zoom: number): string {
  return `${look?.italic ? "italic " : ""}${look?.bold ? 600 : 400} ${14 * zoom}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
}

/** Heights a person dragged, kept as React state in step with the sheet's meta. */
export function useRowHeightMap(meta: Y.Map<unknown>): RowHeightMap {
  const [map, setMap] = useState<RowHeightMap>(() => readRowHeights(meta));
  useEffect(() => {
    // The heights are a nested Y.Map: an entry change does not reach `keysChanged` on `meta`.
    const read = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
      const inner = meta.get(ROW_HEIGHTS);
      const hit = events.some(
        (event) =>
          (event.target === meta && (event as Y.YMapEvent<unknown>).keysChanged.has(ROW_HEIGHTS)) ||
          (inner !== undefined && event.target === inner),
      );
      if (hit) setMap(readRowHeights(meta));
    };
    setMap(readRowHeights(meta));
    meta.observeDeep(read);
    return () => meta.unobserveDeep(read);
  }, [meta]);
  return map;
}

type Input = {
  meta: Y.Map<unknown>;
  rowIds: string[];
  columns: SheetColumn[];
  cellStyles: CellStyleMap;
  values: ValueLookup;
  widths: number[];
  zoom: number;
  rowH: number;
};

/**
 * Row positions for the grid. All rows keep the default height until something wraps or a
 * row edge was dragged; then every row gets a height: the dragged one, or the tallest wrapped
 * cell in it, never less than the default. `setLiveRowHeights` previews a drag (by row id).
 */
export function useRowGeometry(input: Input): {
  geo: RowGeometry;
  setLiveRowHeights: (live: RowHeightMap) => void;
} {
  const { meta, rowIds, columns, cellStyles, values, widths, zoom, rowH } = input;
  const stored = useRowHeightMap(meta);
  const [live, setLiveRowHeights] = useState<RowHeightMap>({});
  const manual = useMemo(() => ({ ...stored, ...live }), [stored, live]);
  const geo = useMemo(() => {
    const wrapCols: number[] = [];
    columns.forEach((col, c) => {
      if (col.style?.wrap) wrapCols.push(c);
    });
    const cellWrap = new Set<string>();
    for (const [key, style] of Object.entries(cellStyles)) if (style.wrap) cellWrap.add(key);
    const hasManual = Object.keys(manual).length > 0;
    const anyWrap = wrapCols.length > 0 || cellWrap.size > 0;
    if (!anyWrap && !hasManual) return uniformGeometry(rowIds.length, rowH);
    const heights = new Array<number>(rowIds.length);
    for (let r = 0; r < rowIds.length; r += 1) {
      const rowId = rowIds[r] as string;
      const fixed = manual[rowId];
      if (fixed !== undefined) {
        heights[r] = Math.round(fixed * zoom);
        continue;
      }
      let lines = 0;
      if (anyWrap) {
        for (let c = 0; c < columns.length; c += 1) {
          const col = columns[c] as SheetColumn;
          const own = cellStyles[`${rowId}:${col.colId}`] as CellStyle | undefined;
          const wrap = own?.wrap ?? col.style?.wrap;
          if (!wrap) continue;
          const value = values.get(`${col.ref}@${rowId}`);
          if (value === undefined || value === "") continue;
          const text = showValue(value, col);
          const look = own ? { ...col.style, ...own } : col.style;
          const width = Math.max(1, (widths[c] ?? 0) - CELL_TEXT_INSET * zoom);
          lines = Math.max(lines, cachedLines(text, width, fontFor(look, zoom)));
        }
      }
      heights[r] =
        lines > 1
          ? Math.max(rowH, Math.round((lines * WRAP_LINE_H + 2 * WRAP_PAD_Y) * zoom))
          : rowH;
    }
    return variableGeometry(heights);
  }, [rowIds, columns, cellStyles, values, widths, zoom, rowH, manual]);
  return { geo, setLiveRowHeights };
}
