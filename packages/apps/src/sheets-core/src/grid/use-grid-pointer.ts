// Pointer and touch handling for the SheetGrid: select, drag, fill, resize, menus.
import {
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { checkClick, checkDown, checkTap, checkUp } from "./checkbox-pointer";
import { wantsRef } from "./formula-assist";
import { LOCAL, moveColumns, moveRows, setColumnWidth } from "./grid-ops";
import {
  addRange,
  extendTo,
  inRange,
  isSelected,
  isWholeCols,
  isWholeRows,
  lastRange,
  rangeOf,
  selectAll,
  selectCols,
  selectRows,
  single,
  type Range,
} from "./selection";
import { edgeSpeed } from "./touch";
import { DEFAULT_W, modKey } from "./grid-shared";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";
import type { GridKeyboard } from "./use-grid-keyboard";

export function useGridPointerPart1(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard,
) {
  const {
    HEAD,
    HEADER_H,
    bounds,
    colAt,
    colCount,
    colLeftInView,
    dockH,
    drag,
    frozenH,
    hitTest,
    lastHandleRange,
    lastPointer,
    lefts,
    pick,
    rowCount,
    rowH,
    rowHeadW,
    rowTopInView,
    scrollerRef,
    selRef,
    setDrop,
    setFillPreview,
    setSel,
    topInset,
    vv,
    widths,
  } = g;
  // ---- pointer ---------------------------------------------------------------
  /** Last pointer position of a drag; the edge loop re-applies it after each scroll step. */
  const dragPos = useRef<{ x: number; y: number; alt: boolean } | null>(null);
  const edgeFrame = useRef(0);
  const edgeTick = useRef<() => void>(() => {});
  /** Client-space position of a range handle's knob (the corner it sits on). */
  const knobPos = (range: Range, end: boolean, axis: "cell" | "row" | "col") => {
    const rect = scrollerRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const top = rect?.top ?? 0;
    const x =
      axis === "row" ? left + rowHeadW / 2 : left + colLeftInView(end ? range.c2 + 1 : range.c1);
    const y =
      axis === "col"
        ? top + topInset + HEADER_H / 2
        : top + (end ? rowTopInView(range.r2) + rowH : rowTopInView(range.r1));
    return { x, y };
  };
  /** Apply a drag at a client position. Called from pointer moves and from the edge auto-scroll loop. */
  const moveDrag = (clientX: number, clientY: number) => {
    const d = drag.current;
    if (!d || d.kind === "touch" || d.kind === "resize") return;
    if (d.kind === "handle") {
      // The corner goes to the cell the knob is over (not the finger, which sits beside it).
      const nudge = d.end ? -2 : 2;
      const hit = hitTest(clientX - d.dx + nudge, clientY - d.dy + nudge);
      if (!hit) return;
      const s = selRef.current;
      const range: Range =
        d.axis === "row"
          ? {
              r1: Math.min(d.fixed.r, hit.r),
              r2: Math.max(d.fixed.r, hit.r),
              c1: 0,
              c2: colCount - 1,
            }
          : d.axis === "col"
            ? {
                r1: 0,
                r2: rowCount - 1,
                c1: Math.min(d.fixed.c, hit.c),
                c2: Math.max(d.fixed.c, hit.c),
              }
            : rangeOf(d.fixed, { r: hit.r, c: hit.c });
      const cur = lastRange(s);
      if (
        s.ranges.length === 1 &&
        cur.r1 === range.r1 &&
        cur.r2 === range.r2 &&
        cur.c1 === range.c1 &&
        cur.c2 === range.c2
      )
        return;
      const active = inRange(range, s.active.r, s.active.c) ? s.active : d.fixed;
      lastHandleRange.current = range;
      setSel({ active, anchor: d.fixed, ranges: [range] });
      return;
    }
    const hit = hitTest(clientX, clientY);
    if (!hit) return;
    const cell = { r: hit.r, c: hit.c };
    if (d.kind === "select") {
      const s = selRef.current;
      const range = lastRange(s);
      const corner = {
        r: s.anchor.r === range.r1 ? range.r2 : range.r1,
        c: s.anchor.c === range.c1 ? range.c2 : range.c1,
      };
      if (corner.r !== cell.r || corner.c !== cell.c) setSel(extendTo(s, cell));
    } else if (d.kind === "pick") {
      pick(rangeOf(d.start, cell), cell, d.start);
    } else if (d.kind === "headers") {
      const s = selRef.current;
      const idx = d.axis === "col" ? hit.c : hit.r;
      const next =
        d.axis === "col"
          ? selectCols(d.anchor, idx, bounds, s.active.r)
          : selectRows(d.anchor, idx, bounds, s.active.c);
      setSel(
        d.add
          ? { ...next, active: s.active, ranges: [...s.ranges.slice(0, -1), ...next.ranges] }
          : { ...next, active: s.active },
      );
    } else if (d.kind === "fill") {
      const R = d.range;
      const dv = cell.r > R.r2 ? cell.r - R.r2 : cell.r < R.r1 ? R.r1 - cell.r : 0;
      const dh = cell.c > R.c2 ? cell.c - R.c2 : cell.c < R.c1 ? R.c1 - cell.c : 0;
      if (dv === 0 && dh === 0) setFillPreview(null);
      else if (dv >= dh)
        setFillPreview({ ...R, r1: Math.min(R.r1, cell.r), r2: Math.max(R.r2, cell.r) });
      else setFillPreview({ ...R, c1: Math.min(R.c1, cell.c), c2: Math.max(R.c2, cell.c) });
    } else if (d.kind === "move") {
      if (d.axis === "col") {
        const x = hit.x;
        const c = colAt(x);
        const mid = (lefts[c] ?? 0) + (widths[c] ?? 0) / 2;
        setDrop({ axis: "col", index: x < mid ? c : c + 1 });
      } else {
        const rel = hit.y - HEAD;
        const r = hit.r;
        const top = rowTopInView(r) - HEAD;
        setDrop({ axis: "row", index: rel < top + rowH / 2 ? r : r + 1 });
      }
    }
  };
  const moveDragRef = useRef(moveDrag);
  moveDragRef.current = moveDrag;
  /**
   * Edge auto-scroll that keeps going while the pointer is still (a finger
   * resting at the bottom edge must keep extending the fill or the range).
   * The bottom edge is the top of the keyboard / docked editor when they cover the grid.
   */
  edgeTick.current = () => {
    edgeFrame.current = 0;
    const d = drag.current;
    const p = dragPos.current;
    const el = scrollerRef.current;
    if (!d || !p || !el || d.kind === "touch" || d.kind === "resize") return;
    if (d.kind === "move" && !d.moved) return;
    const rect = el.getBoundingClientRect();
    const band = lastPointer.current === "touch" ? 40 : 24;
    const bottom = Math.min(rect.top + el.clientHeight, vv.top + vv.height - dockH);
    const lockY =
      (d.kind === "headers" && d.axis === "col") ||
      (d.kind === "handle" && d.axis === "col") ||
      (d.kind === "move" && d.axis === "col");
    const lockX =
      (d.kind === "headers" && d.axis === "row") ||
      (d.kind === "handle" && d.axis === "row") ||
      (d.kind === "move" && d.axis === "row");
    const dy = lockY ? 0 : edgeSpeed(p.y, rect.top + HEAD + frozenH, bottom, band);
    const dx = lockX ? 0 : edgeSpeed(p.x, rect.left + rowHeadW, rect.left + el.clientWidth, band);
    if (!dx && !dy) return;
    const before = el.scrollTop + el.scrollLeft * 1e7;
    if (dy) el.scrollTop += dy;
    if (dx) el.scrollLeft += dx;
    if (el.scrollTop + el.scrollLeft * 1e7 !== before) moveDragRef.current(p.x, p.y);
    edgeFrame.current = requestAnimationFrame(() => edgeTick.current());
  };
  const kickEdgeLoop = () => {
    if (!edgeFrame.current) edgeFrame.current = requestAnimationFrame(() => edgeTick.current());
  };
  useEffect(() => () => cancelAnimationFrame(edgeFrame.current), []);
  return { dragPos, kickEdgeLoop, knobPos, moveDrag };
}

type GridPointerPart1 = ReturnType<typeof useGridPointerPart1>;

export function useGridPointerPart2(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointerPart1,
) {
  const {
    barPointer,
    barRef,
    bounds,
    commit,
    compact,
    drag,
    editRef,
    focusGrid,
    inputRef,
    openMenuAt,
    selRef,
    select,
    setCallout,
    setSel,
    startEdit,
  } = g;
  /**
   * Start editing from a touch. The focus() must happen synchronously inside the
   * touch handler: iOS only raises the keyboard for a focus made during the gesture.
   */
  const beginTouchEdit = () => {
    if (compact) {
      // Phone: edit in the formula bar, docked above the keyboard. Its onFocus starts the edit.
      // Integration: spike 8's bar only starts an edit on a pointer focus (tabbing must not), so
      // mark this programmatic focus as one; without it the double-tap selected but never edited.
      barPointer.current = true;
      barRef.current?.focus({ preventScroll: true });
      return;
    }
    const el = inputRef.current;
    if (el) {
      // The nav input is focused with inputmode=none; re-focus it as a text field.
      el.blur();
      el.inputMode = "text";
      el.focus({ preventScroll: true });
    }
    startEdit("edit");
  };
  /**
   * Spike 8: assistive tech "activate" (VoiceOver double-tap on iOS, VO+Space, NVDA/JAWS default
   * action in browse mode) fires a bare click with no pointer or mouse events before it. Treat
   * it like a tap: select the cell, header or row; activating the active cell again edits it.
   */
  const lastPointerDownAt = useRef(0);
  const onAtClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (checkClick(g, e, performance.now() - lastPointerDownAt.current)) return;
    if (performance.now() - lastPointerDownAt.current < 1000) return;
    const t = (e.target as HTMLElement).closest<HTMLElement>(
      '[role="gridcell"], [role="columnheader"], [role="rowheader"]',
    );
    if (!t) return;
    const role = t.getAttribute("role");
    if (role === "gridcell") {
      const m = /-cell-(\d+)-(\d+)$/.exec(t.id);
      if (!m) return;
      const cell = { r: Number(m[1]), c: Number(m[2]) };
      const s = selRef.current;
      if (
        s.active.r === cell.r &&
        s.active.c === cell.c &&
        s.ranges.length === 1 &&
        !editRef.current
      )
        startEdit("edit");
      else {
        select(single(cell));
        focusGrid();
      }
    } else if (role === "columnheader") {
      const c = Number(t.getAttribute("aria-colindex")) - 2;
      if (c >= 0) select(selectCols(c, c, bounds, selRef.current.active.r), null);
      focusGrid();
    } else {
      const r = Number(t.closest('[role="row"]')?.getAttribute("aria-rowindex")) - 2;
      if (r >= 0) select(selectRows(r, r, bounds, selRef.current.active.c), null);
      focusGrid();
    }
  };
  /** A touch held still for 500 ms: select what is under it and open its menu. */
  const onTouchLongPress = () => {
    const d = drag.current;
    if (d?.kind !== "touch" || d.moved) return;
    drag.current = null;
    if (editRef.current) commit(null);
    setCallout(null);
    const s = selRef.current;
    const range = lastRange(s);
    if (d.zone === "colhead") {
      if (!(isWholeCols(range, bounds) && d.cell.c >= range.c1 && d.cell.c <= range.c2))
        setSel(selectCols(d.cell.c, d.cell.c, bounds));
      openMenuAt(d.startX, d.startY, "col");
    } else if (d.zone === "rowhead") {
      if (!(isWholeRows(range, bounds) && d.cell.r >= range.r1 && d.cell.r <= range.r2))
        setSel(selectRows(d.cell.r, d.cell.r, bounds));
      openMenuAt(d.startX, d.startY, "row");
    } else if (d.zone === "cell") {
      if (!isSelected(s, d.cell.r, d.cell.c)) setSel(single(d.cell));
      openMenuAt(d.startX, d.startY, "cell");
    }
  };
  return { beginTouchEdit, lastPointerDownAt, onAtClick, onTouchLongPress };
}

type GridPointerPart2 = ReturnType<typeof useGridPointerPart2>;

export function useGridPointerPart3(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointerPart1 &
    GridPointerPart2,
) {
  const {
    bounds,
    colCount,
    columns,
    commit,
    drag,
    dragPos,
    editRef,
    focusGrid,
    hitTest,
    knobPos,
    lastDown,
    lastHandleRange,
    lastPointer,
    lastPointerDownAt,
    onTouchLongPress,
    pick,
    rowCount,
    scrollerRef,
    selRef,
    select,
    setCallout,
    setMenu,
    setSel,
    widths,
    zoom,
  } = g;
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    lastPointerDownAt.current = performance.now();
    const el = scrollerRef.current;
    if (!el) return;
    lastPointer.current = e.pointerType;
    const rect = el.getBoundingClientRect();
    if (e.clientX - rect.left > el.clientWidth || e.clientY - rect.top > el.clientHeight) return; // scrollbars
    const target = e.target as HTMLElement;
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit || rowCount === 0 || colCount === 0) return;
    if (e.button === 2) return; // contextmenu handles it
    setMenu(null);
    const cur = editRef.current;
    const handleEl = target.closest("[data-handle]") as HTMLElement | null;

    // Touch on a cell or header: a tap selects, a double-tap edits, a long-press
    // opens the menu. Any movement is left to the browser, which pans with momentum.
    if (e.pointerType === "touch" && !handleEl && !target.closest(".sx-fill-handle, .sx-resize")) {
      const prev = drag.current;
      if (prev?.kind === "touch") {
        // A second finger: a pinch, not a tap.
        window.clearTimeout(prev.timer);
        drag.current = null;
        return;
      }
      const zone = hit.zone;
      const timer = window.setTimeout(onTouchLongPress, 500);
      drag.current = {
        kind: "touch",
        startX: e.clientX,
        startY: e.clientY,
        cell: { r: hit.r, c: hit.c },
        zone,
        moved: false,
        timer,
      };
      return;
    }

    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers (tests) have no capturable id.
    }
    const resizeEl = target.closest(".sx-resize") as HTMLElement | null;
    lastDown.current = target.closest(".sx-fill-handle")
      ? { kind: "handle" }
      : resizeEl
        ? { kind: "resize", col: Number(resizeEl.dataset.col) }
        : checkDown(e, hit);

    if (handleEl) {
      if (cur) commit(null);
      setCallout(null);
      const axis = (handleEl.dataset.axis ?? "cell") as "cell" | "row" | "col";
      const end = handleEl.dataset.handle === "end";
      const range = lastRange(selRef.current);
      const fixed = end ? { r: range.r1, c: range.c1 } : { r: range.r2, c: range.c2 };
      const knob = knobPos(range, end, axis);
      drag.current = {
        kind: "handle",
        axis,
        end,
        fixed,
        dx: e.clientX - knob.x,
        dy: e.clientY - knob.y,
      };
      lastHandleRange.current = range;
      dragPos.current = { x: e.clientX, y: e.clientY, alt: false };
      return;
    }
    if (resizeEl) {
      const c = Number(resizeEl.dataset.col);
      const range = lastRange(selRef.current);
      const cs =
        isWholeCols(range, bounds) && c >= range.c1 && c <= range.c2
          ? Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i)
          : [c];
      drag.current = {
        kind: "resize",
        col: c,
        colIds: cs.map((i) => columns[i]?.colId ?? ""),
        startX: e.clientX,
        startW: (widths[c] ?? DEFAULT_W) / zoom,
      };
      return;
    }
    if (target.closest(".sx-fill-handle")) {
      if (cur) commit(null);
      setCallout(null);
      drag.current = { kind: "fill", range: lastRange(selRef.current) };
      dragPos.current = { x: e.clientX, y: e.clientY, alt: e.altKey };
      return;
    }

    // Pointing at cells while a formula waits for an operand.
    if (cur && hit.zone === "cell" && wantsRef(cur.draft, cur.caret, cur.picked)) {
      const cell = { r: hit.r, c: hit.c };
      if (e.shiftKey && cur.pickAnchor) pick(rangeOf(cur.pickAnchor, cell), cell, cur.pickAnchor);
      else pick(rangeOf(cell, cell), cell, cell);
      drag.current = { kind: "pick", start: e.shiftKey && cur.pickAnchor ? cur.pickAnchor : cell };
      return;
    }
    if (cur) commit(null);

    const s = selRef.current;
    const mod = modKey(e);
    if (hit.zone === "corner") {
      select(selectAll(bounds, s.active), null);
      focusGrid();
      return;
    }
    if (hit.zone === "colhead" || hit.zone === "rowhead") {
      const axis = hit.zone === "colhead" ? "col" : "row";
      const idx = axis === "col" ? hit.c : hit.r;
      const range = lastRange(s);
      const whole = axis === "col" ? isWholeCols(range, bounds) : isWholeRows(range, bounds);
      const inside =
        axis === "col" ? idx >= range.c1 && idx <= range.c2 : idx >= range.r1 && idx <= range.r2;
      if (whole && inside && !e.shiftKey && !mod && s.ranges.length === 1) {
        const from = axis === "col" ? range.c1 : range.r1;
        const count = axis === "col" ? range.c2 - range.c1 + 1 : range.r2 - range.r1 + 1;
        drag.current = {
          kind: "move",
          axis,
          from,
          count,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          hit: idx,
        };
        focusGrid();
        return;
      }
      if (e.shiftKey) {
        const anchor = axis === "col" ? s.anchor.c : s.anchor.r;
        select(
          axis === "col"
            ? selectCols(anchor, idx, bounds, s.active.r)
            : selectRows(anchor, idx, bounds, s.active.c),
          null,
        );
        drag.current = { kind: "headers", axis, anchor, add: false };
      } else if (mod) {
        const add = axis === "col" ? selectCols(idx, idx, bounds) : selectRows(idx, idx, bounds);
        setSel({ ...add, ranges: [...s.ranges, ...add.ranges] });
        drag.current = { kind: "headers", axis, anchor: idx, add: true };
      } else {
        select(
          axis === "col" ? selectCols(idx, idx, bounds, 0) : selectRows(idx, idx, bounds, 0),
          null,
        );
        drag.current = { kind: "headers", axis, anchor: idx, add: false };
      }
      focusGrid();
      return;
    }
    const cell = { r: hit.r, c: hit.c };
    if (e.shiftKey) select(extendTo(s, cell), null);
    else if (mod) select(addRange(s, cell), null);
    else select(single(cell), null);
    drag.current = { kind: "select" };
    focusGrid();
  };
  return { onPointerDown };
}

type GridPointerPart3 = ReturnType<typeof useGridPointerPart3>;

export function useGridPointerPart4(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointerPart1 &
    GridPointerPart2 &
    GridPointerPart3,
) {
  const {
    applyFill,
    beginTouchEdit,
    blockedWrite,
    bounds,
    commit,
    doc,
    drag,
    dragPos,
    drop,
    editRef,
    fillPreview,
    focusGrid,
    kickEdgeLoop,
    lastHandleRange,
    lastTap,
    moveDrag,
    openMenuAt,
    pick,
    readOnlyRef,
    selRef,
    select,
    setCallout,
    setDrop,
    setFillFor,
    setFillPreview,
    setLiveWidths,
    setSel,
    sheet,
    suppressCompat,
    zoom,
  } = g;
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === "touch") {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 8) {
        d.moved = true;
        window.clearTimeout(d.timer);
      }
      return;
    }
    if ((d.kind === "resize" || d.kind === "move") && readOnlyRef.current) {
      setLiveWidths({});
      setDrop(null);
      if (d.kind === "move" && d.moved) blockedWrite();
      if (d.kind === "resize") blockedWrite();
      return;
    }
    if (d.kind === "resize") {
      const w = Math.round(Math.max(32, d.startW + (e.clientX - d.startX) / zoom));
      setLiveWidths(Object.fromEntries(d.colIds.map((id) => [id, w])));
      return;
    }
    if (d.kind === "move" && !d.moved) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      d.moved = true;
    }
    dragPos.current = { x: e.clientX, y: e.clientY, alt: e.altKey };
    moveDrag(e.clientX, e.clientY);
    kickEdgeLoop();
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    dragPos.current = null;
    if (!d || checkUp(g, e, d.kind)) return;
    if (d.kind === "touch") {
      window.clearTimeout(d.timer);
      if (d.moved) return;
      const cur = editRef.current;
      const cell = d.cell;
      if (d.zone === "cell" && cur && wantsRef(cur.draft, cur.caret, cur.picked)) {
        pick(rangeOf(cell, cell), cell, cell);
        return;
      }
      if (cur) commit(null);
      setCallout(null);
      setFillFor(null);
      const s = selRef.current;
      if (d.zone === "corner") {
        select(selectAll(bounds, s.active), null);
        focusGrid();
        return;
      }
      if (d.zone === "colhead" || d.zone === "rowhead") {
        const axis = d.zone === "colhead" ? "col" : "row";
        const idx = axis === "col" ? cell.c : cell.r;
        const range = lastRange(s);
        const whole =
          axis === "col"
            ? isWholeCols(range, bounds) && !isWholeRows(range, bounds)
            : isWholeRows(range, bounds) && !isWholeCols(range, bounds);
        const inside =
          axis === "col" ? idx >= range.c1 && idx <= range.c2 : idx >= range.r1 && idx <= range.r2;
        // A tap on a selected header opens its actions (Numbers does the same).
        if (whole && inside && s.ranges.length === 1) openMenuAt(e.clientX, e.clientY, axis);
        else
          select(
            axis === "col" ? selectCols(idx, idx, bounds, 0) : selectRows(idx, idx, bounds, 0),
            null,
          );
        focusGrid();
        return;
      }
      if (checkTap(g, e, cell)) return;
      const now = performance.now();
      const prev = lastTap.current;
      lastTap.current = { t: now, r: cell.r, c: cell.c };
      setSel(single(cell));
      if (prev && now - prev.t < 350 && prev.r === cell.r && prev.c === cell.c) {
        lastTap.current = null;
        suppressCompat.current = true;
        selRef.current = single(cell);
        beginTouchEdit();
      } else focusGrid();
      return;
    }
    if (d.kind === "handle") {
      // Variant B: offer the common actions right where the finger lifted.
      setCallout(lastHandleRange.current);
      focusGrid();
      return;
    }
    if (d.kind === "resize") {
      const w = Math.round(Math.max(32, d.startW + (e.clientX - d.startX) / zoom));
      doc.transact(() => d.colIds.forEach((id) => setColumnWidth(sheet, id, w)), LOCAL);
      setLiveWidths({});
      return;
    }
    if (d.kind === "fill") {
      const preview = fillPreview;
      setFillPreview(null);
      setFillFor(null);
      if (preview) applyFill(d.range, preview, e.altKey);
      focusGrid();
      return;
    }
    if (d.kind === "move") {
      const target = drop;
      setDrop(null);
      if (!d.moved) {
        // A plain click inside the selected headers selects just that one.
        select(
          d.axis === "col"
            ? selectCols(d.hit, d.hit, bounds, 0)
            : selectRows(d.hit, d.hit, bounds, 0),
          null,
        );
        return;
      }
      if (!target || (target.index >= d.from && target.index <= d.from + d.count)) return;
      const to = target.index;
      const start = to > d.from ? to - d.count : to;
      if (d.axis === "col") {
        moveColumns(sheet, d.from, d.count, to);
        setSel(selectCols(start, start + d.count - 1, bounds, 0));
      } else {
        moveRows(sheet, d.from, d.count, to);
        setSel(selectRows(start, start + d.count - 1, bounds, 0));
      }
    }
  };
  return { onPointerMove, onPointerUp };
}

type GridPointerPart4 = ReturnType<typeof useGridPointerPart4>;

export function useGridPointerTail(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointerPart1 &
    GridPointerPart2 &
    GridPointerPart3 &
    GridPointerPart4,
) {
  const {
    autoFit,
    bounds,
    commit,
    editRef,
    fillDownToNeighbour,
    hitTest,
    lastDown,
    lastPointer,
    openMenuAt,
    selRef,
    setSel,
    startEdit,
  } = g;
  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const down = lastDown.current;
    if (down?.kind === "handle") {
      fillDownToNeighbour();
      return;
    }
    if (down?.kind === "check") return;
    if (down?.kind === "resize") {
      const c = down.col;
      const range = lastRange(selRef.current);
      autoFit(
        isWholeCols(range, bounds) && c >= range.c1 && c <= range.c2
          ? Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i)
          : [c],
      );
      return;
    }
    const hit = hitTest(e.clientX, e.clientY);
    if (hit?.zone === "cell" && !editRef.current) {
      setSel(single({ r: hit.r, c: hit.c }));
      selRef.current = single({ r: hit.r, c: hit.c });
      startEdit("edit");
    }
  };
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    // Android fires contextmenu on a long-press too; the touch timer already handled it.
    if (lastPointer.current === "touch") return;
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) return;
    if (editRef.current) commit(null);
    const s = selRef.current;
    let kind: "cell" | "row" | "col" = "cell";
    if (hit.zone === "colhead") {
      kind = "col";
      const range = lastRange(s);
      if (!(isWholeCols(range, bounds) && hit.c >= range.c1 && hit.c <= range.c2))
        setSel(selectCols(hit.c, hit.c, bounds));
    } else if (hit.zone === "rowhead") {
      kind = "row";
      const range = lastRange(s);
      if (!(isWholeRows(range, bounds) && hit.r >= range.r1 && hit.r <= range.r2))
        setSel(selectRows(hit.r, hit.r, bounds));
    } else if (hit.zone === "cell" && !isSelected(s, hit.r, hit.c))
      setSel(single({ r: hit.r, c: hit.c }));
    openMenuAt(e.clientX, e.clientY, kind);
  };
  // A sheet without rows (a new spreadsheet) has no cell to type in: it opens with one empty
  // row. The file does not keep an empty last row (§7.2), so nothing is saved until someone
  // types. Read from the document, not this render: a second mount adds no second row.
  return {
    onAtClick: g.onAtClick,
    onContextMenu,
    onDoubleClick,
    onPointerDown: g.onPointerDown,
    onPointerMove: g.onPointerMove,
    onPointerUp: g.onPointerUp,
  };
}

export function useGridPointer(g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard) {
  const p1 = useGridPointerPart1(g);
  const p2 = useGridPointerPart2({ ...g, ...p1 });
  const p3 = useGridPointerPart3({ ...g, ...p1, ...p2 });
  const p4 = useGridPointerPart4({ ...g, ...p1, ...p2, ...p3 });
  return useGridPointerTail({ ...g, ...p1, ...p2, ...p3, ...p4 });
}

export type GridPointer = ReturnType<typeof useGridPointer>;
