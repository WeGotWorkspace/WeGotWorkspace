import { useCallback, useEffect, useState, type RefObject } from "react";
import { listWindowRange, type ListWindowRange } from "@/workspace-list/src/workspace-list-window";
import {
  SHEET_OVERSCAN_PX,
  SHEET_ROW_HEADER_WIDTH,
  SHEET_ROW_HEIGHT,
  SHEET_ROW_STEP,
  type GridMetrics,
} from "./sheet-grid-metrics";

export type GridWindow = {
  /** Body row indexes to mount (0 = first row under the frozen block). */
  rows: ListWindowRange;
  /** Column indexes to mount. */
  cols: ListWindowRange;
};

type Viewport = { scrollTop: number; scrollLeft: number; width: number; height: number };

/**
 * Row and column windowing over the shared list-window math. The row window moves in
 * steps of {@link SHEET_ROW_STEP} rows so a scroll repaints a few times per screen, not
 * every pixel.
 */
export function useGridWindow(
  scrollerRef: RefObject<HTMLElement | null>,
  metrics: GridMetrics,
): GridWindow & { viewport: Viewport } {
  const [viewport, setViewport] = useState<Viewport>({
    scrollTop: 0,
    scrollLeft: 0,
    width: 0,
    height: 0,
  });

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = SHEET_ROW_STEP * SHEET_ROW_HEIGHT;
    const next = {
      scrollTop: Math.floor(el.scrollTop / step) * step,
      scrollLeft: Math.floor(el.scrollLeft / 64) * 64,
      width: el.clientWidth,
      height: el.clientHeight,
    };
    setViewport((current) =>
      current.scrollTop === next.scrollTop &&
      current.scrollLeft === next.scrollLeft &&
      current.width === next.width &&
      current.height === next.height
        ? current
        : next,
    );
  }, [scrollerRef]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [measure, scrollerRef]);

  const bodyHeight = Math.max(0, viewport.height - metrics.stickyHeight);
  const rows = listWindowRange(
    metrics.bodyRowOffsets,
    viewport.scrollTop,
    bodyHeight > 0 ? bodyHeight + SHEET_ROW_STEP * SHEET_ROW_HEIGHT : 0,
    SHEET_OVERSCAN_PX,
  );
  const cols = listWindowRange(
    metrics.colOffsets,
    viewport.scrollLeft,
    Math.max(0, viewport.width - SHEET_ROW_HEADER_WIDTH) + 64,
    SHEET_OVERSCAN_PX,
  );
  return { rows, cols, viewport };
}
