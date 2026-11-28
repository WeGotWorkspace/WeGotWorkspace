import { type ClipboardEvent, type CSSProperties } from "react";
import { isCellError } from "../formula/eval";
import { validationProblem } from "../model/validate";
import { segments } from "./formula-assist";
import { isWholeCols, isWholeRows, lastRange, type Range } from "./selection";
import { cellDetails } from "./a11y";
import { DEFAULT_W, ERROR_HELP, rangeLabel, textWidth } from "./sheet-grid-util";
import type { HostProps } from "./sheet-grid-types";
import type { PointerCtx, LayoutCtx } from "./sheet-grid-context";

/** Rendered rows and columns, range handles and selected headers for this render. */
export function computeLayout(g: PointerCtx) {
  const {
    HEAD,
    bounds,
    callout,
    coarse,
    colAt,
    colCount,
    dockH,
    edit,
    fillFor,
    frozen,
    frozenCols,
    frozenH,
    frozenW,
    menu,
    overscan,
    rowCount,
    rowH,
    rowHeadW,
    scroll,
    scrollStep,
    sel,
    touchVariant,
    vv,
  } = g;
  // ---- render ----------------------------------------------------------------
  const bodyRows = Math.max(0, rowCount - frozen);
  // While a finger edits, leave room below the last row so it can scroll above the keyboard.
  const kbPad = edit && coarse ? vv.keyboard + dockH : 0;
  // One row of room under the last row for the Add row button.
  const bodyH = (bodyRows + 1) * rowH + kbPad;
  const viewH = Math.max(0, scroll.h - HEAD - frozenH);
  // Fingers fling: render more rows ahead so momentum scrolling does not show blank rows.
  const os = overscan ?? (coarse ? 12 : 4);
  scrollStep.current = { y: Math.max(1, Math.floor(os / 2)) * rowH, x: 96 };
  const first = frozen + Math.max(0, Math.floor(scroll.top / rowH) - os);
  const last = Math.min(rowCount - 1, frozen + Math.ceil((scroll.top + viewH) / rowH) + os);
  const active = sel.active;

  // Spike 8: columns are windowed too. Every rendered row (header row included) renders the
  // SAME column set in the same DOM order. Browsers build the table model from DOM position,
  // not from aria-colindex, so a row with an extra or missing cell would pair cells with the
  // wrong column header. The active (and edited) cell's column and row are always rendered,
  // even when scrolled out of view, so focus / aria-activedescendant never points at nothing.
  // Frozen columns always render; the window covers what shows right of them.
  const firstCol = Math.max(frozenCols, colAt(scroll.left + frozenW) - 2);
  const lastCol = Math.min(colCount - 1, colAt(scroll.left + Math.max(0, scroll.w - rowHeadW)) + 2);
  const visCols: number[] = [];
  for (let c = 0; c < frozenCols; c += 1) visCols.push(c);
  for (let c = firstCol; c <= lastCol; c += 1) visCols.push(c);
  for (const extra of [active.c, edit?.c])
    if (extra !== undefined && extra < colCount && !visCols.includes(extra)) visCols.push(extra);
  visCols.sort((a, b) => a - b);
  const bodyRowIdx: number[] = [];
  for (let r = first; r <= last; r += 1) bodyRowIdx.push(r);
  for (const extra of [active.r, edit?.r])
    if (extra !== undefined && extra >= frozen && extra < rowCount && !bodyRowIdx.includes(extra))
      bodyRowIdx.push(extra);
  bodyRowIdx.sort((a, b) => a - b);
  const visKey = visCols.join(",");

  // Variant B range handles (finger only). Whole rows/columns get them on the headers.
  const hRange = lastRange(sel);
  const hWholeRows = isWholeRows(hRange, bounds);
  const hWholeCols = isWholeCols(hRange, bounds);
  const sameRange = (a: Range | null, b: Range) =>
    !!a && a.r1 === b.r1 && a.r2 === b.r2 && a.c1 === b.c1 && a.c2 === b.c2;
  const fillMode = sameRange(fillFor, hRange) && sel.ranges.length === 1;
  const showCallout = sameRange(callout, hRange) && sel.ranges.length === 1;
  const needExact = !!edit || !!menu || showCallout;

  const showHandles =
    coarse &&
    touchVariant === "b" &&
    !edit &&
    !fillMode &&
    sel.ranges.length === 1 &&
    !(hWholeRows && hWholeCols);
  const showFillHandle = !coarse || touchVariant === "a" || fillMode;

  const selCols = new Set<number>();
  const selRows = new Set<number>();
  const wholeColSet = new Set<number>();
  const wholeRowSet = new Set<number>();
  for (const range of sel.ranges) {
    for (let c = range.c1; c <= range.c2; c += 1) {
      selCols.add(c);
      if (isWholeCols(range, bounds)) wholeColSet.add(c);
    }
    if (range.r2 - range.r1 < 5000)
      for (let r = range.r1; r <= range.r2; r += 1) {
        selRows.add(r);
        if (isWholeRows(range, bounds)) wholeRowSet.add(r);
      }
  }

  return {
    bodyRows,
    kbPad,
    bodyH,
    viewH,
    os,
    first,
    last,
    active,
    firstCol,
    lastCol,
    visCols,
    bodyRowIdx,
    visKey,
    hRange,
    hWholeRows,
    hWholeCols,
    sameRange,
    fillMode,
    showCallout,
    needExact,
    showHandles,
    showFillHandle,
    selCols,
    selRows,
    wholeColSet,
    wholeRowSet,
  };
}

/** Editor, popover and callout placement; active cell details; cell host and bar values. */
export function computeEditorLayout(g: LayoutCtx) {
  const {
    HEAD,
    active,
    cellFocus,
    coarse,
    colCount,
    colLeftInView,
    colRef,
    columns,
    composing,
    defs,
    dockTop,
    docked,
    edit,
    fileFormAt,
    gridId,
    hRange,
    onCellInput,
    onCellKeyDown,
    onCopyOrCut,
    onPaste,
    peers,
    resolver,
    rowCount,
    rowH,
    rowHeadW,
    rowTopInView,
    scroll,
    scrollerRef,
    segs,
    sel,
    setComposing,
    valueAt,
    vv,
    widths,
  } = g;
  // Editor geometry, in viewport coordinates.
  const edR = edit ? edit.r : active.r;
  const edC = edit ? edit.c : active.c;
  const cellX = colLeftInView(edC);
  const cellY = rowTopInView(edR);
  const cellW = widths[edC] ?? DEFAULT_W;
  const editorW = edit
    ? Math.min(Math.max(cellW, textWidth(edit.draft) + 24), Math.max(cellW, scroll.w - cellX - 4))
    : cellW;
  const navX = Math.max(rowHeadW, Math.min(cellX, scroll.w - cellW));
  const navY = Math.max(HEAD, Math.min(cellY, scroll.h - rowH));
  const inputBox = edit
    ? { left: cellX, top: cellY, width: editorW, height: rowH }
    : { left: navX, top: navY, width: cellW, height: rowH };
  // The active row and column are always rendered (see visCols / bodyRowIdx).
  const activeRendered = active.r < rowCount && active.c < colCount;
  const activeRaw = activeRendered ? fileFormAt(active.r, active.c) : "";
  const activeValue = activeRendered ? valueAt(active.r, active.c) : undefined;
  const activeDetails = edit
    ? ""
    : cellDetails({
        formula: activeRaw.startsWith("=") ? activeRaw : null,
        errorHelp: isCellError(activeValue) ? (ERROR_HELP[activeValue as string] ?? null) : null,
        invalid: isCellError(activeValue)
          ? null
          : validationProblem(activeValue, columns[active.c]?.validate, defs),
        peers: peers
          .filter((p) => p.active.r === active.r && p.active.c === active.c)
          .map((p) => p.user.name),
      });
  const isFormula = !!edit && edit.draft.startsWith("=");
  const acId = `${gridId}-ac`;

  // Popover placement. Phone: above the docked editor. Tablet: below the cell, or
  // above it when the keyboard leaves too little room below.
  const vpTop = scrollerRef.current?.getBoundingClientRect().top ?? 0;
  const roomBelow = vv.top + vv.height - vpTop - (inputBox.top + rowH + 4);
  const acPlacement: "dock" | "below" | "above" = docked
    ? "dock"
    : coarse && roomBelow < 220 && inputBox.top > roomBelow
      ? "above"
      : "below";
  const acStyle: CSSProperties =
    acPlacement === "dock"
      ? {
          position: "fixed",
          left: vv.left + 8,
          width: vv.width - 16,
          top: "auto",
          bottom: window.innerHeight - dockTop + 4,
          maxHeight: Math.min(4.5 * 44 + 8, Math.max(132, dockTop - vv.top - 16)),
        }
      : acPlacement === "above"
        ? {
            left: inputBox.left,
            top: "auto",
            bottom: scroll.h - inputBox.top + 4,
            maxHeight: Math.max(132, inputBox.top - 8),
          }
        : {
            left: inputBox.left,
            top: inputBox.top + rowH + 4,
            maxHeight: coarse ? Math.max(132, roomBelow - 8) : 288,
          };

  // Variant B callout after a handle drag: the iOS-style edit menu, at the selection.
  const calloutW = 300;
  const selTopY = rowTopInView(hRange.r1);
  const calloutTop =
    selTopY - 52 >= HEAD
      ? selTopY - 52
      : Math.min(scroll.h - 52, rowTopInView(hRange.r2) + rowH + 12);
  const calloutLeft = Math.max(4, Math.min(scroll.w - calloutW - 4, colLeftInView(hRange.c1)));

  // Fresh each render: the active row re-renders, the others stay memoised.
  const hostProps: HostProps | null = cellFocus
    ? {
        composing,
        describedBy: activeDetails ? `${gridId}-desc` : undefined,
        onKeyDown: (e) => onCellKeyDown(e),
        onInput: (e) => onCellInput(e.currentTarget),
        onCompositionStart: () => setComposing(true),
        onCompositionEnd: (e) => {
          setComposing(false);
          onCellInput(e.currentTarget, true);
        },
        onCopy: (e) => onCopyOrCut(e as unknown as ClipboardEvent<HTMLInputElement>, false),
        onCut: (e) => onCopyOrCut(e as unknown as ClipboardEvent<HTMLInputElement>, true),
        onPaste: (e) => onPaste(e as unknown as ClipboardEvent<HTMLInputElement>),
      }
    : null;
  const lr = lastRange(sel);
  const nameBox = sel.ranges.length > 1 ? `${sel.ranges.length} ranges` : rangeLabel(lr, colRef);
  const barValue = edit ? edit.draft : rowCount && colCount ? fileFormAt(active.r, active.c) : "";
  // The formula bar colours a formula the same way the cell editor does, editing or not.
  const barIsFormula = barValue.startsWith("=");
  const barSegs = !barIsFormula ? [] : edit ? segs : segments(barValue, resolver);

  return {
    edR,
    edC,
    cellX,
    cellY,
    cellW,
    editorW,
    navX,
    navY,
    inputBox,
    activeRendered,
    activeRaw,
    activeValue,
    activeDetails,
    isFormula,
    acId,
    vpTop,
    roomBelow,
    acPlacement,
    acStyle,
    calloutW,
    selTopY,
    calloutTop,
    calloutLeft,
    hostProps,
    lr,
    nameBox,
    barValue,
    barIsFormula,
    barSegs,
  };
}
