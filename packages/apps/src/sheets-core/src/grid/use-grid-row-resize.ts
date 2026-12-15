// Dragging the bottom edge of a row header sets the row height; a double-click goes back to
// automatic. Its own hook with its own drag state, so the pointer hooks stay as they are:
// the grid asks these handlers first and falls through to selection when they do not apply.
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { MIN_ROW_HEIGHT, setRowHeights } from "../model/ops";
import { isWholeRows, lastRange } from "./selection";
import type { GridCore } from "./use-grid-core";

type RowResize = { rowIds: string[]; startY: number; startH: number };

export function useGridRowResize(g: GridCore) {
  const { blockedWrite, bounds, geo, readOnlyRef, rows, selRef, setLiveRowHeights, sheet, zoom } =
    g;
  const drag = useRef<RowResize | null>(null);
  /** The row whose edge was pressed last: with pointer capture a dblclick targets the scroller. */
  const lastEdge = useRef<number | null>(null);
  const edgeOf = (e: { target: EventTarget | null }) =>
    (e.target as HTMLElement).closest<HTMLElement>(".sx-rowresize");
  /** The rows a resize of row r applies to: the whole-row selection it is part of, else r. */
  const rowIdsFor = (r: number) => {
    const range = lastRange(selRef.current);
    const whole = isWholeRows(range, bounds) && r >= range.r1 && r <= range.r2;
    const from = whole ? range.r1 : r;
    const to = whole ? range.r2 : r;
    return rows.slice(from, to + 1).map((row) => row.rowId);
  };
  const heightAt = (e: ReactPointerEvent, d: RowResize) =>
    Math.round(Math.max(MIN_ROW_HEIGHT, d.startH + (e.clientY - d.startY) / zoom));
  const onRowResizeDown = (e: ReactPointerEvent<HTMLDivElement>): boolean => {
    const edge = edgeOf(e);
    if (!edge || e.button !== 0) {
      lastEdge.current = null;
      return false;
    }
    e.preventDefault();
    const r = Number(edge.dataset.row);
    lastEdge.current = r;
    drag.current = { rowIds: rowIdsFor(r), startY: e.clientY, startH: geo.height(r) / zoom };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers (tests) have no capturable id.
    }
    return true;
  };
  const onRowResizeMove = (e: ReactPointerEvent<HTMLDivElement>): boolean => {
    const d = drag.current;
    if (!d) return false;
    if (!readOnlyRef.current)
      setLiveRowHeights(Object.fromEntries(d.rowIds.map((id) => [id, heightAt(e, d)])));
    return true;
  };
  const onRowResizeUp = (e: ReactPointerEvent<HTMLDivElement>): boolean => {
    const d = drag.current;
    if (!d) return false;
    drag.current = null;
    setLiveRowHeights({});
    if (e.clientY !== d.startY && !blockedWrite()) setRowHeights(sheet, d.rowIds, heightAt(e, d));
    return true;
  };
  const onRowResizeCancel = () => {
    drag.current = null;
    setLiveRowHeights({});
  };
  const onRowResizeDoubleClick = (): boolean => {
    const r = lastEdge.current;
    lastEdge.current = null;
    if (r === null) return false;
    if (!blockedWrite()) setRowHeights(sheet, rowIdsFor(r), undefined);
    return true;
  };
  return {
    onRowResizeCancel,
    onRowResizeDoubleClick,
    onRowResizeDown,
    onRowResizeMove,
    onRowResizeUp,
  };
}
