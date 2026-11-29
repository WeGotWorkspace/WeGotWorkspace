// What the SheetGrid renders: visible window, rows, overlays, headers, editor placement.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ClipboardEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { isCellError } from "../formula/eval";
import { listValues, validationProblem } from "../model/validate";
import {
  hereText,
  REF_COLORS,
  type Suggestion,
  segments,
  wholeColumnWhereValue,
  type Segment,
} from "./formula-assist";
import { compareCellValues, trailingSummaryRows } from "./grid-ops";
import { isWholeCols, isWholeRows, lastRange, rangeOf, type Range } from "./selection";
import { cellDetails, headerLabel, readableOn, selectionSpeech } from "./a11y";
import { DEFAULT_W, ERROR_HELP, fileRef, isMac, rangeLabel, textWidth } from "./grid-shared";
import { GridRow, HostProps } from "./grid-row";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";
import type { GridKeyboard } from "./use-grid-keyboard";
import type { GridPointer } from "./use-grid-pointer";
import type { GridViewport } from "./use-grid-viewport";

export function useGridLayout(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointer & GridViewport,
) {
  const {
    HEAD,
    HEADER_H,
    acIndex,
    acPicked,
    ants,
    barMirrorRef,
    barRef,
    bounds,
    callout,
    cellFocus,
    cellStyles,
    coarse,
    colAt,
    colCount,
    colLeftInView,
    colRef,
    columns,
    composing,
    defs,
    dockH,
    dockTop,
    docked,
    drop,
    edit,
    exactScroll,
    fileFormAt,
    fillFor,
    fillPreview,
    frozen,
    frozenCols,
    frozenH,
    frozenW,
    gridId,
    gridOwnsFocus,
    headerName,
    highlights,
    isColumnRef,
    lefts,
    menu,
    onCellInput,
    onCellKeyDown,
    onCopyOrCut,
    onPaste,
    onSelectionChange,
    onStatusChange,
    overscan,
    peers,
    readOnly,
    readScroll,
    resolver,
    rowCount,
    rowH,
    rowHeadW,
    rowTopInView,
    rows,
    say,
    scroll,
    scrollStep,
    scrollerRef,
    segs,
    sel,
    setComposing,
    sheet,
    sorted,
    startEdit,
    stopGrid,
    totalW,
    touchVariant,
    valueAt,
    values,
    vv,
    widths,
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
  exactScroll.current = needExact;
  useLayoutEffect(() => {
    if (needExact) readScroll.current();
  }, [needExact, readScroll]);
  const showHandles =
    coarse &&
    touchVariant === "b" &&
    !edit &&
    !fillMode &&
    sel.ranges.length === 1 &&
    !(hWholeRows && hWholeCols);
  const showFillHandle = !readOnly && (!coarse || touchVariant === "a" || fillMode);
  const handle = (end: boolean, axis: "cell" | "row" | "col", style: CSSProperties) => (
    <div
      key={`handle-${end ? "end" : "start"}`}
      className={`sx-handle is-${end ? "end" : "start"} is-${axis}`}
      data-handle={end ? "end" : "start"}
      data-axis={axis}
      data-testid={`handle-${end ? "end" : "start"}`}
      aria-hidden="true"
      style={style}
    />
  );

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

  const renderRow = (r: number, top: number) => {
    const row = rows[r];
    if (!row) return null;
    // Everything selection-related this row needs, as one string, so memo can skip unchanged rows.
    let cover = "";
    for (const range of sel.ranges)
      if (r >= range.r1 && r <= range.r2) cover += `${range.c1}-${range.c2},`;
    const headHandle =
      showHandles && hWholeRows ? (r === hRange.r1 ? 1 : 0) | (r === hRange.r2 ? 2 : 0) : 0;
    return (
      <GridRow
        key={row.rowId}
        row={row}
        r={r}
        top={top}
        rowH={rowH}
        rowHeadW={rowHeadW}
        totalW={totalW}
        columns={columns}
        values={values}
        lefts={lefts}
        widths={widths}
        gridId={gridId}
        visCols={visCols}
        visKey={visKey}
        cover={cover}
        activeC={r === active.r ? active.c : -1}
        editing={!!edit && r === active.r}
        activeDescribedBy={r === active.r && activeDetails ? `${gridId}-desc` : undefined}
        host={cellFocus && r === active.r ? hostProps : null}
        head={wholeRowSet.has(r) ? "whole" : selRows.has(r) ? "sel" : ""}
        headHandle={headHandle}
        cellStyles={cellStyles}
        frozenCols={frozenCols}
        defs={defs}
      />
    );
  };

  /**
   * Overlay rectangles for rows [r0, r1] of one layer; yOf maps a row to its top in that
   * layer. `part` picks the columns: "scroll" draws the scrolling columns (x from the row
   * header), "frozen" the frozen strip (x from the strip's left, in its sticky container).
   */
  const overlayFor = (
    r0: number,
    r1: number,
    yOf: (r: number) => number,
    part: "scroll" | "frozen" = "scroll",
  ) => {
    const items: ReactNode[] = [];
    if (r1 < r0) return items;
    const cMin = part === "frozen" ? 0 : frozenCols;
    const cMax = part === "frozen" ? frozenCols - 1 : colCount - 1;
    const x0 = part === "frozen" ? 0 : rowHeadW;
    const box = (range: Range) => {
      const a = Math.max(range.r1, r0);
      const b = Math.min(range.r2, r1);
      const c1 = Math.max(range.c1, cMin);
      const c2 = Math.min(range.c2, cMax);
      if (b < a || c2 < c1) return null;
      return {
        left: x0 + (lefts[c1] ?? 0),
        top: yOf(a),
        width: (lefts[c2 + 1] ?? 0) - (lefts[c1] ?? 0),
        height: (b - a + 1) * rowH,
      };
    };
    sel.ranges.forEach((range, i) => {
      const b = box(range);
      if (b && !(range.r1 === range.r2 && range.c1 === range.c2))
        items.push(<div key={`r${i}`} className="sx-o sx-o-range" style={b} />);
    });
    highlights.forEach((h, i) => {
      const b = box(h.range);
      if (b)
        items.push(
          <div
            key={`h${i}`}
            className="sx-o sx-o-ref"
            data-ref-color={h.color}
            style={{ ...b, color: REF_COLORS[h.color] }}
          />,
        );
    });
    peers.forEach((p) => {
      p.ranges.forEach((range, i) => {
        if (range.r1 === range.r2 && range.c1 === range.c2) return;
        const rb = box(range);
        if (rb)
          items.push(
            <div
              key={`p${p.clientId}r${i}`}
              className="sx-o sx-o-peer-range"
              data-testid="peer-range"
              data-peer={p.user.name}
              data-range={`${range.r1}-${range.c1}:${range.r2}-${range.c2}`}
              style={{ ...rb, color: p.user.color }}
            />,
          );
      });
      const b = box(rangeOf(p.active, p.active));
      if (b)
        items.push(
          <div
            key={`p${p.clientId}`}
            className="sx-o sx-o-peer"
            data-testid="peer-cursor"
            data-peer={p.user.name}
            data-editing={p.editing ? "true" : undefined}
            data-cell={`${p.active.r}-${p.active.c}`}
            style={{ ...b, color: p.user.color }}
          >
            <span
              className="sx-o-peer-label"
              style={{ background: p.user.color, color: readableOn(p.user.color) }}
            >
              {p.user.name}
              {p.editing ? " · editing" : ""}
            </span>
          </div>,
        );
    });
    const a = box(rangeOf(active, active));
    if (a)
      items.push(
        <div key="active" className="sx-o sx-o-active" data-testid="active-outline" style={a} />,
      );
    // A column with allowed values: a dropdown on the active cell lists them.
    if (
      a &&
      !edit &&
      !readOnly &&
      a.width >= 48 &&
      listValues(columns[active.c]?.validate?.list, defs)
    )
      items.push(
        <button
          key="list"
          type="button"
          tabIndex={-1}
          className="sx-cell-list"
          data-testid="cell-list-button"
          aria-label="Show allowed values"
          title={`Show allowed values (${isMac ? "⌥↓" : "Alt+↓"})`}
          style={{
            left: a.left + a.width - 22,
            top: a.top,
            height: a.height,
          }}
          onPointerDown={stopGrid}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => startEdit("edit", undefined, "cell", true)}
        >
          <ChevronDown aria-hidden />
        </button>,
      );
    if (ants) {
      const b = box(ants);
      if (b)
        items.push(<div key="ants" className="sx-o sx-o-ants" data-testid="copy-ants" style={b} />);
    }
    if (fillPreview) {
      const b = box(fillPreview);
      if (b)
        items.push(
          <div
            key="fill"
            className="sx-o sx-o-fill-preview"
            data-testid="fill-preview"
            style={b}
          />,
        );
    }
    const lr = lastRange(sel);
    if (
      showFillHandle &&
      !edit &&
      sel.ranges.length === 1 &&
      lr.r2 >= r0 &&
      lr.r2 <= r1 &&
      lr.c2 >= cMin &&
      lr.c2 <= cMax
    ) {
      const size = coarse ? 14 : 8;
      items.push(
        <div
          key="handle"
          className={`sx-fill-handle${fillMode ? " is-fill-mode" : ""}`}
          data-testid="fill-handle"
          aria-hidden="true"
          style={{
            left: x0 + (lefts[lr.c2 + 1] ?? 0) - size / 2 - 1,
            top: yOf(lr.r2) + rowH - size / 2 - 1,
          }}
        />,
      );
    }
    if (part === "scroll" && drop?.axis === "row" && drop.index >= r0 && drop.index <= r1 + 1) {
      const y = drop.index <= r1 ? yOf(drop.index) : yOf(r1) + rowH;
      items.push(
        <div
          key="drop"
          className="sx-o sx-o-drop"
          data-testid="drop-indicator"
          style={{ left: 0, top: y - 1, width: totalW + rowHeadW, height: 3 }}
        />,
      );
    }
    return items;
  };

  /** Variant B handles for a cell range, in their own layer above the sticky row headers. */
  const handlesFor = (r0: number, r1: number, yOf: (r: number) => number) => {
    const items: ReactNode[] = [];
    if (!showHandles || hWholeRows || hWholeCols) return items;
    if (hRange.r1 >= r0 && hRange.r1 <= r1)
      items.push(
        handle(false, "cell", { left: rowHeadW + (lefts[hRange.c1] ?? 0), top: yOf(hRange.r1) }),
      );
    if (hRange.r2 >= r0 && hRange.r2 <= r1)
      items.push(
        handle(true, "cell", {
          left: rowHeadW + (lefts[hRange.c2 + 1] ?? 0),
          top: yOf(hRange.r2) + rowH,
        }),
      );
    return items;
  };

  // The sorted column, and whether the rows still are in that order (a row added or a value
  // changed since makes it out of date: the arrow dims and a click sorts again).
  const sortState = useMemo(() => {
    if (!sorted) return null;
    const c = columns.findIndex((col) => col.ref === sorted.by);
    if (c < 0) return null;
    const text = (r: number) => {
      const v = valueAt(r, c);
      return v === undefined || v === null ? "" : String(v);
    };
    let inOrder = true;
    const end = rowCount - trailingSummaryRows(sheet, frozen);
    for (let r = frozen + 1; r < end && inOrder; r += 1) {
      const a = text(r - 1);
      const b = text(r);
      let cmp = compareCellValues(a, b);
      if (sorted.order === "desc" && a !== "" && b !== "") cmp = -cmp;
      if (cmp > 0) inOrder = false;
    }
    return { c, desc: sorted.order === "desc", inOrder };
  }, [sorted, columns, valueAt, frozen, rowCount, sheet]);

  const colHead = (c: number, left: number) => {
    const col = columns[c]!;
    const sort = sortState?.c === c ? sortState : null;
    // The suite list's arrow (Drive, Docs): up for A to Z, down for Z to A.
    const SortIcon = sort?.desc ? ArrowDown : ArrowUp;
    const sortTitle = sort
      ? sort.inOrder
        ? `Sorted ${sort.desc ? "Z to A" : "A to Z"}`
        : `Sorted ${sort.desc ? "Z to A" : "A to Z"} before; the rows are out of that order now`
      : "";
    return (
      <div
        key={col.colId}
        role="columnheader"
        aria-colindex={c + 2}
        aria-label={headerLabel(col)}
        aria-sort={sort?.inOrder ? (sort.desc ? "descending" : "ascending") : undefined}
        data-testid={`colhead-${c}`}
        className={`sx-colhead${wholeColSet.has(c) ? " is-whole" : selCols.has(c) ? " is-sel" : ""}`}
        style={{ left, width: widths[c], height: HEADER_H - 1 }}
      >
        {/* A name stands alone; a bare ref (no name yet) is the dimmed label. */}
        {col.name ? <span>{col.name}</span> : <span className="sx-colhead-ref">{col.ref}</span>}
        {sort ? (
          <SortIcon
            className={`sx-sort${sort.inOrder ? "" : " is-stale"}`}
            data-testid="sort-indicator"
            data-state={sort.inOrder ? (sort.desc ? "desc" : "asc") : "stale"}
            aria-hidden
          >
            <title>{sortTitle}</title>
          </SortIcon>
        ) : null}
      </div>
    );
  };
  const resizer = (c: number, left: number) => (
    <div
      key={`rs${columns[c]!.colId}`}
      aria-hidden="true"
      className={`sx-resize${coarse && wholeColSet.has(c) && !wholeRowSet.size ? " is-grip" : ""}`}
      data-col={c}
      data-testid={`resize-${c}`}
      style={{ left }}
    />
  );
  /** The frozen strip's overlay: sticky at the left like the strip itself. */
  const frozenOverlay = (
    r0: number,
    r1: number,
    yOf: (r: number) => number,
    top: number,
    h: number,
  ) =>
    frozenCols > 0 ? (
      <div
        className="sx-overlay sx-overlay--frozen-host"
        aria-hidden="true"
        style={{ top, height: h, bottom: "auto", zIndex: 3 }}
      >
        <div
          className="sx-overlay--frozen-cols"
          style={{ left: rowHeadW, width: frozenW, height: h }}
        >
          {overlayFor(r0, r1, yOf, "frozen")}
        </div>
      </div>
    ) : null;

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
        errorHelp: isCellError(activeValue) ? errorHelpFor(activeValue, activeRaw) : null,
        invalid: isCellError(activeValue)
          ? null
          : validationProblem(activeValue, columns[active.c]?.validate, defs),
        peers: peers
          .filter((p) => p.active.r === active.r && p.active.c === active.c)
          .map((p) => p.user.name),
      });
  function errorHelpFor(value: string, formula: string): string | null {
    const col = value === "#VALUE" ? wholeColumnWhereValue(formula, isColumnRef) : null;
    if (col) return `${col} is the whole column. Did you mean ${hereText(fileRef(col))}?`;
    return ERROR_HELP[value] ?? null;
  }
  const isFormula = !!edit && edit.draft.startsWith("=");
  const acId = `${gridId}-ac`;
  // A suggestion is coloured like its token in the cell; a column wears the colour its
  // ref gets once inserted.
  const acRefColor = (ref: string) => {
    const keys = new Map<string, number>();
    for (const seg of segs)
      if (seg.kind === "ref") keys.set(seg.text.replaceAll("$", "").toLowerCase(), seg.color);
    return keys.get(ref.toLowerCase()) ?? keys.size % REF_COLORS.length;
  };
  const optionLabel = (item: Suggestion) => (
    <span
      className={`sx-option-label ${
        item.kind === "fn"
          ? "sx-t-fn"
          : item.kind === "def"
            ? "sx-t-name"
            : item.kind === "value"
              ? ""
              : "sx-t-ref"
      }`}
      style={item.kind === "col" ? { color: REF_COLORS[acRefColor(item.insert)] } : undefined}
    >
      {item.label}
    </span>
  );
  // Arrowing through a long list keeps the chosen item in view.
  useEffect(() => {
    document.getElementById(`${acId}-${acIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [acId, acIndex, acPicked]);

  const segClass = (seg: Segment) => {
    if (seg.kind === "name") {
      // Still typing this one: not an error yet.
      if (edit && seg.end === edit.caret) return "sx-t-name";
      const known =
        seg.text
          .split(".")
          .reduce<unknown>(
            (o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined),
            defs,
          ) !== undefined;
      return known ? "sx-t-name" : "sx-t-name-unknown";
    }
    return `sx-t-${seg.kind}`;
  };

  const status = useMemo(() => {
    let sum = 0;
    let count = 0;
    let nums = 0;
    let min = Infinity;
    let max = -Infinity;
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
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
    }
    return { sum, count, nums, min, max };
  }, [sel, valueAt]);
  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);
  // Layout effect: the app's format bar must see the new selection before the next click
  // (a passive effect left one quick click acting on the previous cell).
  useLayoutEffect(() => {
    onSelectionChange?.(sel);
  }, [sel, onSelectionChange]);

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
  }, [selKey, edit, gridOwnsFocus]);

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
  const mirrorSpans = (list: Segment[]) =>
    list.map((seg, i) =>
      seg.kind === "ref" ? (
        <span
          key={i}
          className="sx-t-ref"
          data-ref-color={seg.color}
          style={{ color: REF_COLORS[seg.color] }}
        >
          {seg.text}
        </span>
      ) : (
        <span key={i} className={segClass(seg)}>
          {seg.text}
        </span>
      ),
    );
  const syncBarMirror = () => {
    const input = barRef.current;
    const mirror = barMirrorRef.current;
    if (input && mirror) mirror.scrollLeft = input.scrollLeft;
  };

  return {
    acId,
    acPlacement,
    acStyle,
    active,
    activeDetails,
    activeRendered,
    barIsFormula,
    barSegs,
    barValue,
    bodyH,
    bodyRowIdx,
    bodyRows,
    calloutLeft,
    calloutTop,
    colHead,
    first,
    frozenOverlay,
    hRange,
    hWholeCols,
    hWholeRows,
    handle,
    handlesFor,
    inputBox,
    isFormula,
    last,
    mirrorSpans,
    nameBox,
    optionLabel,
    overlayFor,
    renderRow,
    resizer,
    showCallout,
    showHandles,
    status,
    syncBarMirror,
    visCols,
  };
}

export type GridLayout = ReturnType<typeof useGridLayout>;
