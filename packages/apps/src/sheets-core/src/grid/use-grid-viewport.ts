// Viewport effects for the SheetGrid: the edited cell above the keyboard, pinch zoom.
import { useEffect, useLayoutEffect, useRef } from "react";
import { insertRows } from "./grid-ops";

import { readSnap } from "./snapshot";
import { clampZoom, saveZoom } from "./touch";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";
import type { GridKeyboard } from "./use-grid-keyboard";
import type { GridPointer } from "./use-grid-pointer";

export function useGridViewportPart1(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointer,
) {
  const {
    activeCellEl,
    autoFocus,
    barRef,
    book,
    cellFocus,
    coarse,
    columns,
    edit,
    focusGrid,
    focusGridRef,
    gridOwnsFocus,
    menu,
    readOnly,
    rootRef,
    scrollerRef,
    sheet,
    sheetId,
    wantFocus,
  } = g;
  useEffect(() => {
    if (readOnly || columns.length === 0) return;
    if (readSnap(book, sheetId).rowIds.length === 0) insertRows(sheet, 0, 1);
  }, [book, sheetId, sheet, readOnly, columns.length]);
  useEffect(() => {
    // Not on a phone: focus there would bring up a keyboard nobody asked for.
    if (!autoFocus || coarse) return undefined;
    // Opened from a dialog (New spreadsheet), the page is inert until it closes and focus
    // then goes back to a button that unmounts. Try again while focus is nowhere.
    const timers = [50, 250, 600, 1200].map((ms) =>
      window.setTimeout(() => {
        const at = document.activeElement;
        if (at && at !== document.body && !scrollerRef.current?.contains(at)) return;
        if (!scrollerRef.current?.contains(at)) focusGridRef.current();
      }, ms),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
    // Mount only.
  }, [focusGridRef, scrollerRef]);
  // Keep focus in the grid input when it remounts or selection changes.
  useEffect(() => {
    if (!edit && !menu && document.activeElement === document.body) focusGrid();
  }, [edit, menu, focusGrid]);
  // Cell focus model: DOM focus follows the active cell. Runs after every render because the
  // active cell's element can change without the selection changing (a row moved, a peer
  // inserted rows above, the window scrolled it out and back in).
  useLayoutEffect(() => {
    if (!cellFocus || edit || menu || !gridOwnsFocus.current) return;
    const el = activeCellEl();
    if (!el || document.activeElement === el) return;
    const current = document.activeElement;
    const inRoot = !!current && !!rootRef.current?.contains(current);
    const elsewhereInBar =
      current === barRef.current || (current as HTMLElement | null)?.dataset?.testid === "namebox";
    if (
      wantFocus.current ||
      current === document.body ||
      current === null ||
      (inRoot && !elsewhereInBar)
    )
      el.focus({ preventScroll: true });
    if (document.activeElement === el) wantFocus.current = false;
  });
  return {};
}

type GridViewportPart1 = ReturnType<typeof useGridViewportPart1>;

export function useGridViewportTail(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointer & GridViewportPart1,
) {
  const {
    HEAD,
    coarse,
    dockH,
    drag,
    edit,
    frozen,
    frozenH,
    geo,
    headRef,
    rowH,
    rowHeadW,
    rowTopInView,
    scrollerRef,
    setZoom,
    vv,
    zoom,
  } = g;
  // ---- keyboard: keep the edited cell above it ---------------------------------
  useEffect(() => {
    if (!edit || !coarse) return;
    const el = scrollerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const visibleTop = Math.max(rect.top + HEAD + frozenH, vv.top);
    const visibleBottom = Math.min(rect.top + el.clientHeight, vv.top + vv.height - dockH);
    if (edit.r < frozen) return;
    const cellTop = rect.top + rowTopInView(edit.r, el.scrollTop);
    const cellBottom = cellTop + geo.height(edit.r);
    if (cellBottom > visibleBottom - 8) el.scrollTop += cellBottom - (visibleBottom - 8);
    else if (cellTop < visibleTop) el.scrollTop -= visibleTop - cellTop;
    // Only when the edited cell, the keyboard or the dock changes.
  }, [edit?.r, edit?.c, edit?.source, coarse, vv.top, vv.height, dockH, HEAD, scrollerRef]);
  // ---- pinch: grid zoom, not page zoom -------------------------------------------
  const geom = useRef({ zoom, rowH, rowHeadW, frozenH });
  geom.current = { zoom, rowH, rowHeadW, frozenH };
  const pinch = useRef<{ d0: number; z0: number; rowH0: number; ax: number; ay: number } | null>(
    null,
  );
  const zoomAnchor = useRef<{
    z0: number;
    rowH0: number;
    ax: number;
    ay: number;
    cx: number;
    cy: number;
  } | null>(null);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const dist = (t: TouchList) =>
      Math.hypot(
        (t[0]?.clientX ?? 0) - (t[1]?.clientX ?? 0),
        (t[0]?.clientY ?? 0) - (t[1]?.clientY ?? 0),
      );
    const mid = (t: TouchList) => ({
      x: ((t[0]?.clientX ?? 0) + (t[1]?.clientX ?? 0)) / 2,
      y: ((t[0]?.clientY ?? 0) + (t[1]?.clientY ?? 0)) / 2,
    });
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const d = drag.current;
      if (d?.kind === "touch") window.clearTimeout(d.timer);
      if (d && d.kind !== "fill" && d.kind !== "handle") drag.current = null;
      const m = mid(e.touches);
      const rect = el.getBoundingClientRect();
      const L = geom.current;
      pinch.current = {
        d0: Math.max(1, dist(e.touches)),
        z0: L.zoom,
        rowH0: L.rowH,
        ax: el.scrollLeft + m.x - rect.left - L.rowHeadW,
        ay: el.scrollTop + m.y - rect.top - headRef.current - L.frozenH,
      };
    };
    const move = (e: TouchEvent) => {
      const p = pinch.current;
      if (!p || e.touches.length !== 2) return;
      e.preventDefault();
      const z = clampZoom((p.z0 * dist(e.touches)) / p.d0);
      const m = mid(e.touches);
      zoomAnchor.current = { z0: p.z0, rowH0: p.rowH0, ax: p.ax, ay: p.ay, cx: m.x, cy: m.y };
      setZoom(z);
    };
    const end = (e: TouchEvent) => {
      if (!pinch.current || e.touches.length >= 2) return;
      pinch.current = null;
      saveZoom(geom.current.zoom);
    };
    // Safari's own pinch events: stop the page from zooming while the grid zooms.
    const gesture = (e: Event) => e.preventDefault();
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    el.addEventListener("gesturestart", gesture);
    el.addEventListener("gesturechange", gesture);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
      el.removeEventListener("gesturestart", gesture);
      el.removeEventListener("gesturechange", gesture);
    };
  }, [drag, headRef, scrollerRef, setZoom]);
  // Keep the content under the pinch centre where it was.
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const el = scrollerRef.current;
    if (!a || !el) return;
    zoomAnchor.current = null;
    const rect = el.getBoundingClientRect();
    el.scrollLeft = (a.ax * zoom) / a.z0 - (a.cx - rect.left - rowHeadW);
    el.scrollTop = (a.ay * rowH) / a.rowH0 - (a.cy - rect.top - headRef.current - frozenH);
  }, [zoom, headRef, scrollerRef]);
  return {};
}

export function useGridViewport(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointer,
) {
  const p1 = useGridViewportPart1(g);
  return useGridViewportTail({ ...g, ...p1 });
}

export type GridViewport = ReturnType<typeof useGridViewport>;
