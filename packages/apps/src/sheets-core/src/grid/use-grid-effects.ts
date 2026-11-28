import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { isWholeCols, isWholeRows, lastRange } from "./selection";
import { selectionSpeech } from "./a11y";
import { clampZoom, saveZoom } from "./touch";
import type { OpsCtx, EditorLayoutCtx, SpeechCtx } from "./sheet-grid-context";

/** Focus follows the grid; the edited cell stays above the keyboard. */
export function useGridFocusEffects(g: OpsCtx) {
  const {
    HEAD,
    activeCellEl,
    autoFocus,
    barRef,
    cellFocus,
    coarse,
    dockH,
    edit,
    focusGrid,
    frozen,
    frozenH,
    gridOwnsFocus,
    menu,
    rootRef,
    rowH,
    rowTopInView,
    scrollerRef,
    vv,
    wantFocus,
  } = g;
  useEffect(() => {
    if (autoFocus) window.setTimeout(focusGrid, 50);
    // Mount only.
  }, []);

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
    const cellBottom = cellTop + rowH;
    if (cellBottom > visibleBottom - 8) el.scrollTop += cellBottom - (visibleBottom - 8);
    else if (cellTop < visibleTop) el.scrollTop -= visibleTop - cellTop;
    // Only when the edited cell, the keyboard or the dock changes.
  }, [edit?.r, edit?.c, edit?.source, coarse, vv.top, vv.height, dockH, HEAD]);
}

/** Pinch zooms the grid, not the page, around the pinch centre. */
export function usePinchZoom(g: OpsCtx) {
  const { drag, frozenH, headRef, rowH, rowHeadW, scrollerRef, setZoom, zoom } = g;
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
  }, []);
  // Keep the content under the pinch centre where it was.
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const el = scrollerRef.current;
    if (!a || !el) return;
    zoomAnchor.current = null;
    const rect = el.getBoundingClientRect();
    el.scrollLeft = (a.ax * zoom) / a.z0 - (a.cx - rect.left - rowHeadW);
    el.scrollTop = (a.ay * rowH) / a.rowH0 - (a.cy - rect.top - headRef.current - frozenH);
  }, [zoom]);

  return { geom, pinch, zoomAnchor };
}

/** Exact scroll while positioned, suggestion scroll, status numbers, selection callbacks. */
export function useGridStatus(g: EditorLayoutCtx) {
  const {
    acId,
    acIndex,
    acPicked,
    exactScroll,
    needExact,
    onSelectionChange,
    onStatusChange,
    readScroll,
    sel,
    valueAt,
  } = g;
  exactScroll.current = needExact;
  useLayoutEffect(() => {
    if (needExact) readScroll.current();
  }, [needExact]);

  // Arrowing through a long list keeps the chosen item in view.
  useEffect(() => {
    document.getElementById(`${acId}-${acIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [acId, acIndex, acPicked]);

  const status = useMemo(() => {
    let sum = 0;
    let count = 0;
    let nums = 0;
    let seen = 0;
    for (const range of sel.ranges) {
      for (let r = range.r1; r <= range.r2 && seen < 200_000; r += 1)
        for (let c = range.c1; c <= range.c2; c += 1) {
          seen += 1;
          const v = valueAt(r, c);
          if (v === undefined || v === "") continue;
          count += 1;
          if (typeof v === "number") {
            sum += v;
            nums += 1;
          }
        }
    }
    return { sum, count, nums };
  }, [sel, valueAt]);
  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);
  // Layout effect: the app's format bar must see the new selection before the next click
  // (a passive effect left one quick click acting on the previous cell).
  useLayoutEffect(() => {
    onSelectionChange?.(sel);
  }, [sel, onSelectionChange]);

  return { status };
}

/** Speak the selected range's size, debounced. */
export function useSelectionSpeech(g: SpeechCtx) {
  const { bounds, edit, gridOwnsFocus, headerName, say, sel, status } = g;
  // Range size is not expressed by focus (focus stays on the active cell): say it, debounced so
  // holding Shift+arrow gives one line when the key is released, not one per step.
  const selKey = sel.ranges.map((x) => `${x.r1},${x.c1},${x.r2},${x.c2}`).join(";");
  const lastSaidSel = useRef("");
  useEffect(() => {
    if (edit || !gridOwnsFocus.current) return;
    const t = window.setTimeout(() => {
      const range = lastRange(sel);
      const all =
        sel.ranges.length === 1 && isWholeRows(range, bounds) && isWholeCols(range, bounds);
      const text = selectionSpeech(sel.ranges, headerName, {
        all,
        wholeRows: isWholeRows(range, bounds),
        wholeCols: isWholeCols(range, bounds),
        sum: status.nums > 0 ? status.sum : null,
      });
      if (text && text !== lastSaidSel.current) say(text);
      lastSaidSel.current = text;
    }, 250);
    return () => window.clearTimeout(t);
    // selKey covers sel.ranges; status follows sel.
  }, [selKey, edit]);

  return { selKey, lastSaidSel };
}
