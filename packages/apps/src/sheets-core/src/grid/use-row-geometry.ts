import { useEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import {
  readRowHeights,
  ROW_HEIGHT_PREFIX,
  type CellStyleMap,
  type RowHeightMap,
} from "../model/ops";
import { mergeAt, type MergeRange } from "../model/merges";
import type { CellStyle, SheetColumn } from "../model/view";
import { showValue, textWidth } from "./grid-shared";
import { uniformGeometry, variableGeometry, type RowGeometry } from "./row-geometry";
import type { ValueLookup } from "./use-sheet-data";
import { wrapLines } from "./wrap-measure";

/** Line height and vertical padding of a wrapped cell at zoom 1 (see `.sx-cell.is-wrap`). */
export const WRAP_LINE_H = 20;
export const WRAP_PAD_Y = 8;
const FALLBACK_FAMILY = "system-ui, -apple-system, 'Segoe UI', sans-serif";

/** What the cell paints with: its font family, base size and horizontal padding (px, not zoomed). */
export type CellMetrics = { family: string; size: number; padX: number };

export function cellMetrics(): CellMetrics {
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const root = typeof document === "undefined" ? null : document.querySelector(".sx-root");
  const css = root ? getComputedStyle(root) : null;
  const padX = parseFloat(css?.getPropertyValue("--sx-cell-pad-x") ?? "");
  return {
    family: css?.fontFamily || FALLBACK_FAMILY,
    size: coarse ? 16 : 14,
    padX: Number.isFinite(padX) ? padX : coarse ? 8 : 12,
  };
}

/** Horizontal room a cell's text loses to its padding on both sides and the right border. */
export function cellTextInset(m: CellMetrics): number {
  return 2 * m.padX + 1;
}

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

export function fontFor(look: CellStyle | undefined, zoom: number, m: CellMetrics): string {
  return `${look?.italic ? "italic " : ""}${look?.bold ? 600 : 400} ${m.size * zoom}px ${m.family}`;
}

/** Heights a person dragged, kept as React state in step with the sheet's meta. */
export function useRowHeightMap(meta: Y.Map<unknown>): RowHeightMap {
  const [map, setMap] = useState<RowHeightMap>(() => readRowHeights(meta));
  useEffect(() => {
    const read = (event: Y.YMapEvent<unknown>) => {
      for (const key of event.keysChanged)
        if (key.startsWith(ROW_HEIGHT_PREFIX)) {
          setMap(readRowHeights(meta));
          return;
        }
    };
    setMap(readRowHeights(meta));
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [meta]);
  return map;
}

type Input = {
  /** The sheet view: its meta holds the dragged heights, its `rowIds` the row order. */
  view: { meta: Y.Map<unknown>; rowIds: string[] };
  columns: SheetColumn[];
  cellStyles: CellStyleMap;
  values: ValueLookup;
  widths: number[];
  zoom: number;
  rowH: number;
  /** Rows (by index) that take no height (#2657). */
  hiddenRows: ReadonlySet<number>;
  /** Merged ranges: wrapped text in one is measured over its whole width (#2660). */
  merges?: readonly MergeRange[];
};

/**
 * Row positions for the grid. All rows keep the default height until something wraps or a
 * row edge was dragged; then every row gets a height (hidden rows get none): the dragged one, or the tallest wrapped
 * cell in it, never less than the default. `setLiveRowHeights` previews a drag (by row id).
 */
export function useRowGeometry(input: Input): {
  geo: RowGeometry;
  setLiveRowHeights: (live: RowHeightMap) => void;
} {
  const { view, columns, cellStyles, values, widths, zoom, rowH, hiddenRows, merges } = input;
  const { meta, rowIds } = view;
  const stored = useRowHeightMap(meta);
  const [live, setLiveRowHeights] = useState<RowHeightMap>({});
  // The web font arrives after the first measure; measure again once it is there.
  // Before `.sx-root` mounts the fallback family is used; passes while the font is
  // still swapping cache fallback widths under the real family, so drop the cache.
  const [fontEpoch, setFontEpoch] = useState(0);
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => {
      if (!alive) return;
      lineCache.clear();
      setFontEpoch((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, []);
  const manual = useMemo(() => ({ ...stored, ...live }), [stored, live]);
  const geo = useMemo(() => {
    const wrapCols: number[] = [];
    // A hidden column has no width and nothing to wrap: it never makes a row taller.
    const hiddenColIds = new Set(columns.flatMap((col) => (col.hidden ? [col.colId] : [])));
    columns.forEach((col, c) => {
      if (col.style?.wrap && !col.hidden) wrapCols.push(c);
    });
    const cellWrap = new Set<string>();
    for (const [key, style] of Object.entries(cellStyles))
      if (style.wrap && !hiddenColIds.has(key.slice(key.indexOf(":") + 1))) cellWrap.add(key);
    const hasManual = Object.keys(manual).length > 0;
    const anyWrap = wrapCols.length > 0 || cellWrap.size > 0;
    if (!anyWrap && !hasManual && hiddenRows.size === 0)
      return uniformGeometry(rowIds.length, rowH);
    const metrics = cellMetrics();
    const inset = cellTextInset(metrics);
    const heights = new Array<number>(rowIds.length);
    // Merges over several rows: the height their text needs, settled once every row has its own.
    const tall: { m: MergeRange; need: number }[] = [];
    for (let r = 0; r < rowIds.length; r += 1) {
      const rowId = rowIds[r] as string;
      if (hiddenRows.has(r)) {
        heights[r] = 0;
        continue;
      }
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
          if (!wrap || col.hidden) continue;
          const value = values.get(`${col.ref}@${rowId}`);
          if (value === undefined || value === "") continue;
          const text = showValue(value, col);
          const look = own ? { ...col.style, ...own } : col.style;
          const m = mergeAt(merges, r, c);
          // Covered cells are empty and never draw; the top-left one spans the whole merge.
          if (m && (m.r1 !== r || m.c1 !== c)) continue;
          let span = widths[c] ?? 0;
          if (m) {
            span = 0;
            for (let k = m.c1; k <= m.c2; k += 1) span += widths[k] ?? 0;
          }
          const width = Math.max(1, span - inset);
          const n = cachedLines(text, width, fontFor(look, zoom, metrics));
          if (m && m.r2 > m.r1) {
            tall.push({ m, need: Math.round((n * WRAP_LINE_H + 2 * WRAP_PAD_Y) * zoom) });
            continue;
          }
          lines = Math.max(lines, n);
        }
      }
      heights[r] =
        lines > 1
          ? Math.max(rowH, Math.round((lines * WRAP_LINE_H + 2 * WRAP_PAD_Y) * zoom))
          : rowH;
    }
    // A multi-row merge already has the height of its rows: grow the last one by the rest.
    for (const { m, need } of tall) {
      let have = 0;
      for (let r = m.r1; r <= m.r2; r += 1) have += heights[r] ?? 0;
      let last = m.r2;
      while (last > m.r1 && (hiddenRows.has(last) || manual[rowIds[last] as string] !== undefined))
        last -= 1;
      if (need > have && !hiddenRows.has(last) && manual[rowIds[last] as string] === undefined)
        heights[last] = (heights[last] ?? 0) + (need - have);
    }
    return variableGeometry(heights);
    // fontEpoch only forces a re-measure once web fonts load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    rowIds,
    columns,
    cellStyles,
    values,
    widths,
    zoom,
    rowH,
    manual,
    fontEpoch,
    hiddenRows,
    merges,
  ]);
  return { geo, setLiveRowHeights };
}
