// What the SheetGrid renders: visible window, rows, overlays, headers, editor placement.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ClipboardEvent,
  type CSSProperties,
} from "react";
import { isCellError } from "../formula/eval";
import { cellColumn } from "../model/cell-meta";
import { validationProblem } from "../model/validate";
import { byRowAnchors } from "../model/merges";
import {
  hereText,
  REF_COLORS,
  type Suggestion,
  segments,
  wholeColumnWhereValue,
  type Segment,
} from "./formula-assist";
import { isWholeCols, isWholeRows, lastRange } from "./selection";
import { cellDetails, selectionSpeech } from "./a11y";
import { ERROR_HELP, fileRef, rangeLabel } from "./grid-shared";
import { GridRow, HostProps } from "./grid-row";
import { useStyleCtx } from "./use-style-ctx";
import { focusHeader, hiddenRowMarks, showRowsLabel, useHiddenMenu } from "./grid-hidden";
import { setRowsHidden } from "../model/ops";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";
import type { GridKeyboard } from "./use-grid-keyboard";
import type { GridPointer } from "./use-grid-pointer";
import type { GridViewport } from "./use-grid-viewport";

import {
  useGridLayoutPart1,
  useGridLayoutPart2,
  useGridLayoutPart3,
  type GridLayoutPart1,
  type GridLayoutPart2,
  type GridLayoutPart3,
} from "./use-grid-layout-base";

export function useGridLayoutPart4(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointer &
    GridViewport &
    GridLayoutPart1 &
    GridLayoutPart2 &
    GridLayoutPart3,
) {
  const {
    acIndex,
    acPicked,
    active,
    activeRaw,
    activeValue,
    bounds,
    cellMeta,
    coarse,
    columns,
    defs,
    ruleAt,
    rows,
    docked,
    edit,
    gridId,
    gridOwnsFocus,
    headerName,
    inputBox,
    isColumnRef,
    onSelectionChange,
    onStatusChange,
    peers,
    say,
    scrollerRef,
    segs,
    sel,
    valueAt,
    vv,
  } = g;
  // The cell's own type (spec §3.7) decides over the column's.
  const activeCol = columns[active.c];
  const activeType = activeCol
    ? cellColumn(activeCol, cellMeta[`${rows[active.r]?.rowId}:${activeCol.colId}`]).type
    : undefined;
  const activeDetails = edit
    ? ""
    : cellDetails({
        formula: activeRaw.startsWith("=") ? activeRaw : null,
        errorHelp: isCellError(activeValue) ? errorHelpFor(activeValue, activeRaw) : null,
        invalid: isCellError(activeValue)
          ? null
          : validationProblem(activeValue, ruleAt(active.r, active.c), defs, activeType),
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
    let bools = 0;
    let checked = 0;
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
          if (typeof v === "boolean") {
            bools += 1;
            if (v) checked += 1;
          }
          if (typeof v === "number") {
            sum += v;
            nums += 1;
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
    }
    return { sum, count, nums, bools, checked, min, max };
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
  const roomBelow = vv.top + vv.height - vpTop - (inputBox.top + inputBox.height + 4);
  const acPlacement: "dock" | "below" | "above" = docked
    ? "dock"
    : coarse && roomBelow < 220 && inputBox.top > roomBelow
      ? "above"
      : "below";
  return { acId, acPlacement, activeDetails, isFormula, optionLabel, roomBelow, segClass, status };
}

type GridLayoutPart4 = ReturnType<typeof useGridLayoutPart4>;

type HiddenRun = { first: number; count: number; end: boolean; ids: string[]; idxs: number[] };

/** The part of each hidden run a person hid: a run only the filter hides carries no chip. */
function manualRuns(
  marks: { first: number; count: number; end: boolean }[],
  manual: Set<number>,
  rows: GridCore["rows"],
): HiddenRun[] {
  const out: HiddenRun[] = [];
  for (const m of marks) {
    const idxs: number[] = [];
    for (let i = m.first; i < m.first + m.count; i += 1) if (manual.has(i)) idxs.push(i);
    if (idxs.length === 0) continue;
    out.push({
      first: idxs[0]!,
      count: idxs.length,
      end: m.end,
      idxs,
      ids: idxs.map((i) => rows[i]!.rowId),
    });
  }
  return out;
}

/** The "show hidden rows" chips for the runs a row carries, with the open menu's entries. */
function hiddenRunChips(a: {
  runs: HiddenRun[];
  rows: GridCore["rows"];
  /** Rows a person hid; the ones the filter hides come back with the filter, not with a chip. */
  manual: Set<number>;
  hiddenMenu: ReturnType<typeof useHiddenMenu>;
  readOnly: boolean;
  sheet: GridCore["sheet"];
  act: (text: string) => void;
}) {
  const { runs, rows, manual, hiddenMenu, readOnly, sheet, act } = a;
  return runs.map(({ first: runFirst, ids: runIds, idxs, end }) => {
    const own = runIds.map((id, i) => ({
      id,
      label: `Row ${idxs[i]! + 1}`,
      r: idxs[i]!,
    }));
    // The open menu lists what it was opened on plus this run, minus what is shown now.
    let listed: typeof own = own;
    let owner = false;
    if (hiddenMenu.openIds) {
      const opened = new Set(hiddenMenu.openIds);
      const want = new Set([...hiddenMenu.openIds, ...runIds]);
      const all: typeof own = [];
      let first = "";
      rows.forEach((row, i) => {
        if (!manual.has(i)) return;
        if (!first && opened.has(row.rowId)) first = row.rowId;
        if (want.has(row.rowId)) all.push({ id: row.rowId, label: `Row ${i + 1}`, r: i });
      });
      // Only the chip whose run holds the first opened row carries the menu.
      owner = first !== "" && runIds.includes(first);
      if (owner) listed = all;
    }
    return {
      label: showRowsLabel(runFirst, runIds.length),
      count: runIds.length,
      edge: end ? ("end" as const) : runFirst === 0 ? ("start" as const) : undefined,
      readOnly,
      menuOpen: owner,
      onMenuOpenChange: (open: boolean) => hiddenMenu.setOpenIds(open ? runIds : null),
      menu: { heading: "Hidden rows", entries: listed },
      onShow: (ids?: string[]) => {
        const shown = ids ?? listed.map((e) => e.id);
        setRowsHidden(sheet, shown, false);
        const first = listed.find((e) => e.id === shown[0]);
        act(shown.length === 1 ? `${first?.label ?? "Row"} shown` : `${shown.length} rows shown`);
        if (!ids) return;
        const left = listed.filter((e) => !shown.includes(e.id));
        if (left.length === 0) {
          hiddenMenu.setOpenIds(null);
          if (first) focusHeader(`[data-row-id="${first.id}"]`);
        } else hiddenMenu.setOpenIds(left.map((e) => e.id));
      },
    };
  });
}

/** Where the formula autocomplete popover sits for the chosen placement. */
function autocompleteStyle(a: {
  acPlacement: "dock" | "below" | "above";
  vv: { left: number; top: number; width: number; height: number };
  dockTop: number;
  inputBox: { left: number; top: number; height: number };
  scroll: { h: number };
  coarse: boolean;
  roomBelow: number;
}): CSSProperties {
  const { acPlacement, vv, dockTop, inputBox, scroll, coarse, roomBelow } = a;
  return acPlacement === "dock"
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
          top: inputBox.top + inputBox.height + 4,
          maxHeight: coarse ? Math.max(132, roomBelow - 8) : 288,
        };
}

export function useGridLayoutPart5(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointer &
    GridViewport &
    GridLayoutPart1 &
    GridLayoutPart2 &
    GridLayoutPart3 &
    GridLayoutPart4,
) {
  const hiddenMenu = useHiddenMenu();
  const {
    HEAD,
    acPlacement,
    readOnly,
    act,
    sheet,
    active,
    geo,
    activeDetails,
    barMirrorRef,
    barRef,
    cellFocus,
    cellMeta,
    cellStyles,
    coarse,
    colCount,
    colLeftInView,
    colRef,
    columns,
    composing,
    defs,
    ruleAt,
    dockTop,
    edit,
    fileFormAt,
    frozen,
    frozenCols,
    gridId,
    hRange,
    hWholeRows,
    hiddenRows,
    manualHiddenRows: manual,
    inputBox,
    lefts,
    merges,
    onCellInput,
    onCellKeyDown,
    onCopyOrCut,
    onPaste,
    resolver,
    roomBelow,
    rowCount,
    rowHeadW,
    rowTopInView,
    rows,
    scroll,
    segClass,
    segs,
    sel,
    selRows,
    setComposing,
    showHandles,
    totalW,
    values,
    visCols,
    visKey,
    vv,
    wholeRowSet,
    widths,
  } = g;
  const acStyle = autocompleteStyle({
    acPlacement,
    vv,
    dockTop,
    inputBox,
    scroll,
    coarse,
    roomBelow,
  });
  // Variant B callout after a handle drag: the iOS-style edit menu, at the selection.
  const calloutW = 300;
  const selTopY = rowTopInView(hRange.r1);
  const calloutTop =
    selTopY - 52 >= HEAD
      ? selTopY - 52
      : Math.min(scroll.h - 52, rowTopInView(hRange.r2) + geo.height(hRange.r2) + 12);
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
  const styleCtx = useStyleCtx(g);
  const rowIdAt = (i: number) => rows[i]?.rowId;
  const renderRow = (r: number, top: number) => {
    const row = rows[r];
    if (!row) return null;
    // Everything selection-related this row needs, as one string, so memo can skip unchanged rows.
    let cover = "";
    for (const range of sel.ranges)
      if (r >= range.r1 && r <= range.r2) cover += `${range.c1}-${range.c2},`;
    const headHandle =
      showHandles && hWholeRows ? (r === hRange.r1 ? 1 : 0) | (r === hRange.r2 ? 2 : 0) : 0;
    const anchors = byRowAnchors(merges, r, frozen, frozenCols, rowIdAt, (i) => hiddenRows.has(i));
    // Hidden rows stay in the list at zero height; the row next to a hidden run carries its marker.
    const isHidden = hiddenRows.has(r);
    // A row can carry two markers: the run right above it, and a run below it to the end.
    const runs = isHidden
      ? []
      : manualRuns(hiddenRowMarks(hiddenRows, r, rows.length), manual, rows);
    let hiddenMark = 0;
    for (const run of runs) hiddenMark |= run.end ? 2 : 1;
    const showHidden = hiddenRunChips({ runs, rows, manual, hiddenMenu, readOnly, sheet, act });
    return (
      <GridRow
        key={row.rowId}
        row={row}
        r={r}
        top={top}
        rowH={geo.height(r)}
        geo={geo}
        hiddenMark={hiddenMark}
        showHidden={showHidden}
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
        activeC={r === g.activeRow ? active.c : -1}
        editing={!!edit && r === g.activeRow}
        activeDescribedBy={r === g.activeRow && activeDetails ? `${gridId}-desc` : undefined}
        host={cellFocus && r === g.activeRow ? hostProps : null}
        head={wholeRowSet.has(r) ? "whole" : selRows.has(r) ? "sel" : ""}
        headHandle={headHandle}
        cellMeta={cellMeta}
        cellStyles={cellStyles}
        frozen={frozen}
        frozenCols={frozenCols}
        defs={defs}
        ruleAt={ruleAt}
        merges={merges}
        anchors={anchors}
        styleCtx={styleCtx}
      />
    );
  };
  return {
    acStyle,
    barIsFormula,
    barSegs,
    barValue,
    calloutLeft,
    calloutTop,
    mirrorSpans,
    nameBox,
    renderRow,
    syncBarMirror,
  };
}

type GridLayoutPart5 = ReturnType<typeof useGridLayoutPart5>;

export function useGridLayoutTail(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboard &
    GridPointer &
    GridViewport &
    GridLayoutPart1 &
    GridLayoutPart2 &
    GridLayoutPart3 &
    GridLayoutPart4 &
    GridLayoutPart5,
) {
  return {
    acId: g.acId,
    acPlacement: g.acPlacement,
    acStyle: g.acStyle,
    active: g.active,
    activeDetails: g.activeDetails,
    activeRendered: g.activeRendered,
    barIsFormula: g.barIsFormula,
    barSegs: g.barSegs,
    barValue: g.barValue,
    bodyH: g.bodyH,
    bodyRowIdx: g.bodyRowIdx,
    bodyRows: g.bodyRows,
    calloutLeft: g.calloutLeft,
    calloutTop: g.calloutTop,
    colHead: g.colHead,
    first: g.first,
    frozenOverlay: g.frozenOverlay,
    hRange: g.hRange,
    hWholeCols: g.hWholeCols,
    hWholeRows: g.hWholeRows,
    handle: g.handle,
    handlesFor: g.handlesFor,
    inputBox: g.inputBox,
    isFormula: g.isFormula,
    last: g.last,
    mirrorSpans: g.mirrorSpans,
    nameBox: g.nameBox,
    optionLabel: g.optionLabel,
    overlayFor: g.overlayFor,
    renderRow: g.renderRow,
    resizer: g.resizer,
    showCallout: g.showCallout,
    showHandles: g.showHandles,
    status: g.status,
    syncBarMirror: g.syncBarMirror,
    visCols: g.visCols,
  };
}

export function useGridLayout(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboard & GridPointer & GridViewport,
) {
  const p1 = useGridLayoutPart1(g);
  const p2 = useGridLayoutPart2({ ...g, ...p1 });
  const p3 = useGridLayoutPart3({ ...g, ...p1, ...p2 });
  const p4 = useGridLayoutPart4({ ...g, ...p1, ...p2, ...p3 });
  const p5 = useGridLayoutPart5({ ...g, ...p1, ...p2, ...p3, ...p4 });
  return useGridLayoutTail({ ...g, ...p1, ...p2, ...p3, ...p4, ...p5 });
}

export type GridLayout = ReturnType<typeof useGridLayout>;
