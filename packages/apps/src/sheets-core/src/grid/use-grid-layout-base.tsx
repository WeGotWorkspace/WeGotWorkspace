// Geometry, headers and cells: the first parts of useGridLayout.
import { useLayoutEffect, useMemo, type CSSProperties, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { firstShownRow, mergeAt } from "../model/merges";
import { dropdownList, listValues } from "../model/validate";
import { REF_COLORS } from "./formula-assist";
import { compareCellValues, trailingSummaryRows } from "./grid-ops";
import { ColumnFilterButton } from "./grid-filter";
import { isWholeCols, isWholeRows, lastRange, rangeOf, type Range } from "./selection";
import { headerLabel, readableOn } from "./a11y";
import { DEFAULT_W, isMac, textWidth } from "./grid-shared";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";
import type { GridKeyboard } from "./use-grid-keyboard";
import type { GridPointer } from "./use-grid-pointer";
import type { GridViewport } from "./use-grid-viewport";

export function useGridLayoutPart1(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointer & GridViewport,
) {
  const {
    HEAD,
    bounds,
    callout,
    coarse,
    colAt,
    colCount,
    dockH,
    edit,
    exactScroll,
    fillFor,
    frozen,
    frozenCols,
    frozenH,
    frozenW,
    geo,
    menu,
    merges,
    overscan,
    readOnly,
    readScroll,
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
  const bodyH = geo.total - frozenH + rowH + kbPad;
  const viewH = Math.max(0, scroll.h - HEAD - frozenH);
  // Fingers fling: render more rows ahead so momentum scrolling does not show blank rows.
  const os = overscan ?? (coarse ? 12 : 4);
  scrollStep.current = { y: Math.max(1, Math.floor(os / 2)) * rowH, x: 96 };
  const first = Math.max(frozen, geo.at(frozenH + scroll.top) - os);
  const last = Math.min(rowCount - 1, geo.at(frozenH + scroll.top + viewH) + os);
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
  // A merge is drawn by the top-left cell of its piece in each pane (a merge across the freeze
  // line has a piece in the scrolling part): keep that column and row rendered while any of
  // the merge shows.
  for (const m of merges) {
    const left = Math.max(m.c1, frozenCols);
    if (left < firstCol && m.c2 >= firstCol && !visCols.includes(left)) visCols.push(left);
  }
  visCols.sort((a, b) => a - b);
  const bodyRowIdx: number[] = [];
  for (let r = first; r <= last; r += 1) bodyRowIdx.push(r);
  for (const m of merges) {
    const shown = firstShownRow(m, (i) => geo.height(i) === 0);
    const top = Math.max(shown, frozen);
    if (shown >= 0 && top < first && m.r2 >= first && !bodyRowIdx.includes(top))
      bodyRowIdx.push(top);
  }
  // A merge whose top row is hidden is drawn (and focused) on its first visible row.
  const drawnRow = (row: number, col: number) => {
    const m = mergeAt(merges, row, col);
    return m && geo.height(m.r1) === 0 ? firstShownRow(m, (i) => geo.height(i) === 0) : row;
  };
  const activeRow = drawnRow(active.r, active.c);
  for (const extra of [activeRow, edit ? drawnRow(edit.r, edit.c) : undefined])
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
  // Peer name tags flip on the live scroll position, so a peer needs it exact too.
  const needExact = !!edit || !!menu || showCallout || g.peers.length > 0;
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
  return {
    active,
    activeRow,
    bodyH,
    bodyRowIdx,
    bodyRows,
    fillMode,
    first,
    hRange,
    hWholeCols,
    hWholeRows,
    handle,
    last,
    selCols,
    selRows,
    showCallout,
    showFillHandle,
    showHandles,
    visCols,
    visKey,
    wholeColSet,
    wholeRowSet,
  };
}

/** Height of the name tag hung above a co-editor's cell (see .sx-o-peer-label). */
const PEER_LABEL_H = 16;

export type GridLayoutPart1 = ReturnType<typeof useGridLayoutPart1>;

function PeerCursor({
  peer: p,
  box,
  below,
}: {
  peer: GridCore["peers"][number];
  box: CSSProperties;
  below: boolean;
}) {
  return (
    <div
      className="sx-o sx-o-peer"
      data-testid="peer-cursor"
      data-peer={p.user.name}
      data-editing={p.editing ? "true" : undefined}
      data-cell={`${p.active.r}-${p.active.c}`}
      style={{ ...box, color: p.user.color }}
    >
      <span
        className={below ? "sx-o-peer-label sx-o-peer-label--below" : "sx-o-peer-label"}
        style={{ background: p.user.color, color: readableOn(p.user.color) }}
      >
        {p.user.name}
        {p.editing ? " · editing" : ""}
      </span>
    </div>
  );
}

export function useGridLayoutPart2(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointer &
    GridViewport &
    GridLayoutPart1,
) {
  const {
    active,
    ants,
    coarse,
    colCount,
    defs,
    HEAD,
    ruleAt,
    drop,
    edit,
    fillMode,
    fillPreview,
    frozen,
    frozenCols,
    frozenH,
    geo,
    highlights,
    lefts,
    merges,
    peers,
    readOnly,
    rowHeadW,
    rowTopInView,
    sel,
    showFillHandle,
    startEdit,
    stopGrid,
    totalW,
  } = g;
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
        height: geo.top(b + 1) - geo.top(a),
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
      if (b) {
        const limit = HEAD + (p.active.r < frozen ? 0 : frozenH) + PEER_LABEL_H;
        items.push(
          <PeerCursor
            key={`p${p.clientId}`}
            peer={p}
            box={b}
            below={rowTopInView(p.active.r) < limit}
          />,
        );
      }
    });
    const a = box(mergeAt(merges, active.r, active.c) ?? rangeOf(active, active));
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
      listValues(dropdownList(ruleAt(active.r, active.c)), defs)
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
            top: yOf(lr.r2) + geo.height(lr.r2) - size / 2 - 1,
          }}
        />,
      );
    }
    if (part === "scroll" && drop?.axis === "row" && drop.index >= r0 && drop.index <= r1 + 1) {
      const y = drop.index <= r1 ? yOf(drop.index) : yOf(r1) + geo.height(r1);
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
  return { overlayFor };
}

export type GridLayoutPart2 = ReturnType<typeof useGridLayoutPart2>;

export function useGridLayoutPart3(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointer &
    GridViewport &
    GridLayoutPart1 &
    GridLayoutPart2,
) {
  const {
    HEAD,
    HEADER_H,
    active,
    coarse,
    colCount,
    colLeftInView,
    columns,
    edit,
    fileFormAt,
    filter,
    filterKeep,
    filterText,
    setFilter,
    frozen,
    frozenCols,
    frozenW,
    hRange,
    hWholeCols,
    geo,
    hWholeRows,
    handle,
    lefts,
    merges,
    overlayFor,
    rowCount,
    rowHeadW,
    rowTopInView,
    scroll,
    selCols,
    sheet,
    showHandles,
    sorted,
    valueAt,
    wholeColSet,
    wholeRowSet,
    widths,
  } = g;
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
          top: yOf(hRange.r2) + geo.height(hRange.r2),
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
    // A marker on the edge of a visible column that has hidden ones next to it (a run to the
    // end of the sheet marks the last visible column).
    const hiddenLeft = c > 0 && !!columns[c - 1]?.hidden;
    let hiddenRight = false;
    if (columns[c + 1]?.hidden) {
      let end = c + 1;
      while (columns[end]?.hidden) end += 1;
      hiddenRight = end >= columns.length;
    }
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
        tabIndex={-1}
        className={`sx-colhead${wholeColSet.has(c) ? " is-whole" : selCols.has(c) ? " is-sel" : ""}${hiddenLeft ? " has-hidden-left" : ""}${hiddenRight ? " has-hidden-right" : ""}`}
        style={{
          left,
          width: widths[c],
          height: HEADER_H - 1,
          display: col.hidden ? "none" : undefined,
        }}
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
        {filter ? (
          <ColumnFilterButton
            {...{ c, columns, rowCount, filter, setFilter, textAt: filterText, keep: filterKeep }}
          />
        ) : null}
      </div>
    );
  };
  const resizer = (c: number, left: number) =>
    columns[c]!.hidden ? null : (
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
  // A merged cell is edited across the whole merge.
  const editMerge = mergeAt(merges, edR, edC);
  let cellW = widths[edC] ?? DEFAULT_W;
  if (editMerge) for (let k = editMerge.c1 + 1; k <= editMerge.c2; k += 1) cellW += widths[k] ?? 0;
  const editorW = edit
    ? Math.min(Math.max(cellW, textWidth(edit.draft) + 24), Math.max(cellW, scroll.w - cellX - 4))
    : cellW;
  const navX = Math.max(rowHeadW, Math.min(cellX, scroll.w - cellW));
  const cellH = editMerge ? geo.top(editMerge.r2 + 1) - geo.top(editMerge.r1) : geo.height(edR);
  const navY = Math.max(HEAD, Math.min(cellY, scroll.h - cellH));
  const inputBox = edit
    ? { left: cellX, top: cellY, width: editorW, height: cellH }
    : { left: navX, top: navY, width: cellW, height: cellH };
  // The active row and column are always rendered (see visCols / bodyRowIdx).
  const activeRendered = active.r < rowCount && active.c < colCount;
  const activeRaw = activeRendered ? fileFormAt(active.r, active.c) : "";
  const activeValue = activeRendered ? valueAt(active.r, active.c) : undefined;
  return {
    activeRaw,
    activeRendered,
    activeValue,
    colHead,
    frozenOverlay,
    handlesFor,
    inputBox,
    resizer,
  };
}

export type GridLayoutPart3 = ReturnType<typeof useGridLayoutPart3>;
