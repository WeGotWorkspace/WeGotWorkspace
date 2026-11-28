import { type CSSProperties, type ReactNode } from "react";
import { REF_COLORS, type Suggestion, type Segment } from "./formula-assist";
import { lastRange, rangeOf, type Range } from "./selection";
import { headerLabel, readableOn } from "./a11y";
import { GridRow } from "./grid-row";
import type { StatusCtx } from "./sheet-grid-context";

/** Rows, overlays, handles and column headers. */
export function createRenderers(g: StatusCtx) {
  const {
    HEADER_H,
    active,
    activeDetails,
    ants,
    cellFocus,
    cellStyles,
    coarse,
    colCount,
    columns,
    defs,
    drop,
    edit,
    fillMode,
    fillPreview,
    frozenCols,
    frozenW,
    gridId,
    hRange,
    hWholeCols,
    hWholeRows,
    highlights,
    hostProps,
    lefts,
    peers,
    rowH,
    rowHeadW,
    rows,
    sel,
    selCols,
    selRows,
    showFillHandle,
    showHandles,
    totalW,
    values,
    visCols,
    visKey,
    wholeColSet,
    wholeRowSet,
    widths,
  } = g;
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

  const colHead = (c: number, left: number) => {
    const col = columns[c]!;
    return (
      <div
        key={col.colId}
        role="columnheader"
        aria-colindex={c + 2}
        aria-label={headerLabel(col)}
        data-testid={`colhead-${c}`}
        className={`sx-colhead${wholeColSet.has(c) ? " is-whole" : selCols.has(c) ? " is-sel" : ""}`}
        style={{ left, width: widths[c], height: HEADER_H - 1 }}
      >
        {/* A name stands alone; a bare ref (no name yet) is the dimmed label. */}
        {col.name ? <span>{col.name}</span> : <span className="sx-colhead-ref">{col.ref}</span>}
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

  return { handle, renderRow, overlayFor, handlesFor, colHead, resizer, frozenOverlay };
}

/** Coloured formula text and suggestion labels for the bar and the cell editor. */
export function createBarParts(g: StatusCtx) {
  const { barMirrorRef, barRef, defs, edit, segs } = g;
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
        item.kind === "fn" ? "sx-t-fn" : item.kind === "def" ? "sx-t-name" : "sx-t-ref"
      }`}
      style={item.kind === "col" ? { color: REF_COLORS[acRefColor(item.insert)] } : undefined}
    >
      {item.label}
    </span>
  );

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

  return { acRefColor, optionLabel, segClass, mirrorSpans, syncBarMirror };
}
