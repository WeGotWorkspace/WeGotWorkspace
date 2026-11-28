import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { columnLetters } from "../model/ops";
import { type Cell } from "./selection";
import { DEFAULT_W, fileRef } from "./sheet-grid-util";
import type { Hit } from "./sheet-grid-types";
import type { StateCtx } from "./sheet-grid-context";

/** Column geometry, hit testing, scrolling into view and the scroll state. */
export function useGridGeometry(g: StateCtx) {
  const {
    HEAD,
    columns,
    frozen,
    frozenCols,
    frozenH,
    liveWidths,
    rowCount,
    rowH,
    rowHeadW,
    scroll,
    scrollerRef,
    setScroll,
    zoom,
  } = g;
  // ---- geometry ---------------------------------------------------------------
  const widths = useMemo(
    () =>
      columns.map((col) => Math.round((liveWidths[col.colId] ?? col.width ?? DEFAULT_W) * zoom)),
    [columns, liveWidths, zoom],
  );
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = 0;
    for (const w of widths) {
      out.push(x);
      x += w;
    }
    out.push(x);
    return out;
  }, [widths]);
  const totalW = lefts[lefts.length - 1] ?? 0;
  /** Width of the frozen columns (they stay left while the rest scrolls). */
  const frozenW = lefts[frozenCols] ?? 0;
  const colAt = useCallback(
    (x: number) => {
      if (x < 0) return 0;
      for (let c = 0; c < widths.length; c += 1) if (x < (lefts[c + 1] ?? 0)) return c;
      return Math.max(0, widths.length - 1);
    },
    [lefts, widths],
  );

  /** Row top in viewport coordinates (below the column header). */
  const liveTop = () => scrollerRef.current?.scrollTop ?? scroll.top;
  const liveLeft = () => scrollerRef.current?.scrollLeft ?? scroll.left;
  /** Left edge of column c in viewport coordinates (frozen columns do not scroll). */
  const colLeftInView = (c: number, left = liveLeft()) =>
    rowHeadW + (lefts[c] ?? 0) - (c < frozenCols ? 0 : left);
  const rowTopInView = (r: number, top = liveTop()) =>
    r < frozen ? HEAD + r * rowH : HEAD + frozenH + (r - frozen) * rowH - top;

  const hitTest = useCallback(
    (clientX: number, clientY: number): Hit | null => {
      const el = scrollerRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const vx = clientX - rect.left;
      const vy = clientY - rect.top;
      // Over the frozen strip the content does not scroll.
      const inFrozen = vx >= rowHeadW && vx < rowHeadW + frozenW;
      const contentX = vx - rowHeadW + (inFrozen ? 0 : el.scrollLeft);
      const c = colAt(contentX);
      let r: number;
      if (vy < HEAD) r = -1;
      else if (vy < HEAD + frozenH) r = Math.floor((vy - HEAD) / rowH);
      else r = frozen + Math.floor((vy - HEAD - frozenH + el.scrollTop) / rowH);
      r = Math.max(-1, Math.min(rowCount - 1, r));
      const inRowHead = vx < rowHeadW;
      const zone =
        r < 0 && inRowHead ? "corner" : r < 0 ? "colhead" : inRowHead ? "rowhead" : "cell";
      return { zone, r: Math.max(0, r), c, x: contentX, y: vy };
    },
    [HEAD, colAt, frozen, frozenH, frozenW, rowCount, rowH, rowHeadW],
  );

  const scrollIntoView = useCallback(
    (cell: Cell) => {
      const el = scrollerRef.current;
      if (!el) return;
      const x = lefts[cell.c] ?? 0;
      const w = widths[cell.c] ?? DEFAULT_W;
      const viewW = el.clientWidth - rowHeadW;
      // A frozen column is always in view; the others must clear the frozen strip.
      if (cell.c >= frozenCols) {
        if (x - frozenW < el.scrollLeft) el.scrollLeft = x - frozenW;
        else if (x + w > el.scrollLeft + viewW) el.scrollLeft = x + w - viewW;
      }
      if (cell.r >= frozen) {
        const y = (cell.r - frozen) * rowH;
        const viewH = el.clientHeight - HEAD - frozenH;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + rowH > el.scrollTop + viewH) el.scrollTop = y + rowH - viewH;
      }
      // Render the new window in the same pass as the selection, not a frame later on the scroll event.
      readScroll.current();
    },
    [HEAD, frozen, frozenCols, frozenH, frozenW, lefts, rowH, widths, rowHeadW],
  );

  /**
   * Scroll position as React state. While nothing is positioned in viewport
   * coordinates (no editor, menu or callout), it moves in steps of half the
   * overscan, so a fling re-renders every few rows instead of every frame.
   * Positions read the live scrollTop/scrollLeft instead (liveTop/liveLeft).
   */
  const exactScroll = useRef(true);
  const scrollStep = useRef({ y: 32, x: 96 });
  const readScroll = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const read = () => {
      const exact = exactScroll.current;
      const { y, x } = scrollStep.current;
      const top = exact ? el.scrollTop : Math.floor(el.scrollTop / y) * y;
      const left = exact ? el.scrollLeft : Math.floor(el.scrollLeft / x) * x;
      const w = el.clientWidth;
      const h = el.clientHeight;
      setScroll((prev) =>
        prev.top === top && prev.left === left && prev.w === w && prev.h === h
          ? prev
          : { top, left, w, h },
      );
    };
    readScroll.current = read;
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro.disconnect();
    };
  }, []);

  return {
    widths,
    lefts,
    totalW,
    frozenW,
    colAt,
    liveTop,
    liveLeft,
    colLeftInView,
    rowTopInView,
    hitTest,
    scrollIntoView,
    exactScroll,
    scrollStep,
    readScroll,
  };
}

/** Refs and lookups by position: column refs, names, raw and computed values, defs. */
export function useGridLookups(g: StateCtx) {
  const { book, columns, rows, sheetId, values, view } = g;
  // ---- derived ---------------------------------------------------------------
  const colRef = useCallback(
    (c: number) => fileRef(columns[c]?.ref ?? columnLetters(c + 1)),
    [columns],
  );
  /** Column name as a screen reader user hears it in announcements. */
  const headerName = useCallback(
    (c: number) => columns[c]?.name ?? columns[c]?.ref ?? `column ${c + 1}`,
    [columns],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const rawAt = useCallback(
    (r: number, c: number) => view.rawById(rows[r]?.rowId ?? "", columns[c]?.colId ?? ""),
    [view, rows, columns],
  );
  const valueAt = useCallback(
    (r: number, c: number) => values.get(`${columns[c]?.ref ?? ""}@${rows[r]?.rowId ?? ""}`),
    [values, rows, columns],
  );
  const isEmpty = useCallback((r: number, c: number) => rawAt(r, c) === "", [rawAt]);
  // Top-level defs merged with the sheet's own; `values` changes whenever the doc does.
  const defs = useMemo(() => book.defs(sheetId), [book, sheetId, values]);

  return { colRef, headerName, rowsRef, columnsRef, rawAt, valueAt, isEmpty, defs };
}
