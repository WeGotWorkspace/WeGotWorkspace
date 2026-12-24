// The SheetGrid's state, refs and collaboration wiring: the first parts of useGridCore.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import {
  CELL_STYLES,
  readCellStyles,
  readHiddenRows,
  readFreeze,
  type CellStyleMap,
  type Freeze,
} from "../model/ops";
import { firstShownRow, mergeAt } from "../model/merges";
import type { SheetColumn } from "../model/view";
import { useCellMeta } from "./use-cell-meta";
import { useSheetData } from "./use-sheet-data";
import { useRowGeometry } from "./use-row-geometry";
import { type YcsvClip } from "./clipboard";
import { readSorted, type SortedBy } from "./grid-ops";
import type { LastDown } from "./checkbox-pointer";
import {
  clampSelection,
  mergeAnchor,
  single,
  type Cell,
  type Range,
  type Selection,
} from "./selection";
import { loadZoom, useCoarsePointer, useVisualViewport } from "./touch";
import { DEFAULT_W, Drag, EditState, Hit, Props, User, VIEW_ONLY } from "./grid-shared";
import { useGridFilter } from "../filter/use-grid-filter";

export type ValidationTarget = { r1: number; r2: number; c1: number; c2: number };

/** A collaborator's cursor and selection, from awareness. */
export type Peer = {
  clientId: number;
  user: User;
  ranges: Range[];
  active: Cell;
  editing?: boolean;
};

export function useGridCorePart1(props: Props) {
  const {
    book,
    sheetId,
    values: valueSource,
    undo,
    onStepElsewhere,
    initialSel,
    height = "100%",
    onSelectionChange,
    onStatusChange,
    showStatus = true,
    awareness,
    user,
    focusModel = "descendant",
    announceRemoteEdits = true,
    remoteWindowMs = 10_000,
    autoFocus = false,
    touchVariant = "a",
    topInset: chromeInset = 0,
    overscan,
    onRendered,
    readOnly = false,
    onAction,
    onPasteHeader,
    onOpenColumnSettings,
    filterKey,
  } = props;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onPasteHeaderRef = useRef(onPasteHeader);
  onPasteHeaderRef.current = onPasteHeader;
  // The band over which the formula bar floats (when the app asks for one) and the header.
  const [barH, setBarH] = useState(0);
  const topInset = chromeInset > 0 ? chromeInset + barH : 0;
  const coarse = useCoarsePointer();
  /** Column header: a step taller than a row (32 / 40), so it follows the row size. */
  const HEADER_H = coarse ? 42 : 38;
  /** Scroller top to the bottom of the column header. */
  const HEAD = topInset + HEADER_H;
  const headRef = useRef(HEAD);
  headRef.current = HEAD;
  const barSlotRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = barSlotRef.current;
    if (!el || chromeInset <= 0) return;
    const measure = () => setBarH(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [chromeInset]);
  const cellFocus = focusModel === "cell";
  const doc = book.doc;
  const sheet = useMemo(() => ({ doc, id: sheetId }), [doc, sheetId]);
  const { columns, rows, values, view } = useSheetData(book, sheetId, valueSource);
  useLayoutEffect(() => onRendered?.());
  const gridId = useId().replaceAll(":", "");
  const rowCount = rows.length;
  const colCount = columns.length;
  // The view hands out the same array until a merge, row or column changes.
  const merges = view.merges;
  // Hidden rows (sheet meta, by row id) have no height. Without any, positions are r * rowH.
  // `manualHiddenRows` are the ones a person hid (the chip shows them again); `hiddenRows` adds
  // what the person's filter (#2654) hides, which only the filter shows again.
  const hiddenKey = readHiddenRows(sheet).sort().join(",");
  const manualHiddenRows = useMemo(() => {
    const ids = new Set(hiddenKey === "" ? [] : hiddenKey.split(","));
    const out = new Set<number>();
    if (ids.size > 0) rows.forEach((row, r) => ids.has(row.rowId) && out.add(r));
    return out;
  }, [hiddenKey, rows]);
  const hiddenCols = useMemo(
    () => new Set(columns.flatMap((col, c) => (col.hidden ? [c] : []))),
    [columns],
  );
  const [freezeRaw, setFreezeRaw] = useState<Freeze>(() => readFreeze(view.meta));
  useEffect(() => {
    const meta = view.meta;
    const read = () =>
      setFreezeRaw((prev) => {
        const next = readFreeze(meta);
        return prev.rows === next.rows && prev.columns === next.columns ? prev : next;
      });
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view]);
  /** The column the rows were last sorted by (spec §3.8 `sorted`), shared through the file. */
  const [sorted, setSorted] = useState<SortedBy | null>(() => readSorted(view.meta));
  useEffect(() => {
    const meta = view.meta;
    const read = () =>
      setSorted((prev) => {
        const next = readSorted(meta);
        return prev?.by === next?.by && prev?.order === next?.order ? prev : next;
      });
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view]);
  const frozen = Math.max(0, Math.min(freezeRaw.rows, rowCount));
  /** Frozen columns; at least one column keeps scrolling. */
  const frozenCols = Math.max(0, Math.min(freezeRaw.columns, colCount - 1));
  const { filter, setFilter, filteredOut, filteredRef, filterKeep, filterText, hiddenRows } =
    useGridFilter({
      filterKey,
      sheetId,
      sheet,
      columns,
      rows,
      values,
      rowCount,
      frozen,
      manualHiddenRows,
    });
  const bounds = useMemo(
    () => ({ rows: rowCount, cols: colCount, merges, hiddenRows, hiddenCols }),
    [rowCount, colCount, merges, hiddenRows, hiddenCols],
  );
  const [cellStyles, setCellStyleMap] = useState<CellStyleMap>(() => readCellStyles(sheet));
  const cellMeta = useCellMeta(sheet, view);
  return {
    HEAD,
    HEADER_H,
    announceRemoteEdits,
    autoFocus,
    awareness,
    barSlotRef,
    book,
    bounds,
    merges,
    cellFocus,
    cellMeta,
    cellStyles,
    chromeInset,
    coarse,
    colCount,
    columns,
    doc,
    frozen,
    frozenCols,
    gridId,
    headRef,
    filter,
    filteredOut,
    filteredRef,
    filterKeep,
    filterText,
    hiddenRows,
    manualHiddenRows,
    setFilter,
    height,
    initialSel,
    onActionRef,
    onOpenColumnSettings,
    onPasteHeaderRef,
    onSelectionChange,
    onStatusChange,
    onStepElsewhere,
    overscan,
    readOnly,
    readOnlyRef,
    remoteWindowMs,
    rowCount,
    rows,
    setCellStyleMap,
    sheet,
    sheetId,
    showStatus,
    sorted,
    topInset,
    touchVariant,
    undo,
    user,
    values,
    view,
  };
}

export type GridCorePart1 = ReturnType<typeof useGridCorePart1>;

/** Left edge of each column, then the right edge of the last. */
function columnLefts(widths: number[]): number[] {
  const out: number[] = [];
  let x = 0;
  for (const w of widths) {
    out.push(x);
    x += w;
  }
  out.push(x);
  return out;
}

/** Pixel width of a column: hidden ones take none. */
function columnPixels(col: SheetColumn, live: Record<string, number>, zoom: number): number {
  if (col.hidden) return 0;
  return Math.round((live[col.colId] ?? col.width ?? DEFAULT_W) * zoom);
}

export function useGridCorePart2(g: GridCorePart1) {
  const {
    bounds,
    coarse,
    columns,
    frozen,
    hiddenRows,
    initialSel,
    onActionRef,
    readOnlyRef,
    setCellStyleMap,
    sheet,
    values,
    view,
  } = g;
  useEffect(() => {
    const meta = view.meta;
    const read = (event: Y.YMapEvent<unknown>) => {
      if (event.keysChanged.has(CELL_STYLES)) setCellStyleMap(readCellStyles(sheet));
    };
    setCellStyleMap(readCellStyles(sheet));
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view, sheet, setCellStyleMap]);
  const vv = useVisualViewport();
  /** Grid zoom (pinch on touch). Per person and device, not in the document. */
  const [zoom, setZoom] = useState(() => (typeof window === "undefined" ? 1 : loadZoom()));
  const rowH = Math.round((coarse ? 40 : 36) * zoom);
  const [selRaw, setSel] = useState<Selection>(() => initialSel ?? single({ r: 0, c: 0 }));
  const sel = useMemo(() => clampSelection(selRaw, bounds), [selRaw, bounds]);
  const selRef = useRef(sel);
  selRef.current = sel;
  const [edit, setEdit] = useState<EditState | null>(null);
  const editRef = useRef<EditState | null>(null);
  editRef.current = edit;
  const [scroll, setScroll] = useState({ top: 0, left: 0, w: 800, h: 400 });
  /** Phone-sized: the editor docks above the keyboard instead of sitting in the cell. */
  const compact = coarse && (scroll.w < 600 || vv.height + vv.keyboard < 500);
  const rowHeadW = compact ? 40 : 52;
  /** Variant B: the range "Fill" was chosen for; the fill handle shows only while the selection is still that range. */
  const [fillFor, setFillFor] = useState<Range | null>(null);
  /** Variant B: the range the callout belongs to (shown after a handle drag). */
  const [callout, setCallout] = useState<Range | null>(null);
  const lastHandleRange = useRef<Range | null>(null);
  const [liveWidths, setLiveWidths] = useState<Record<string, number>>({});
  const [fillPreview, setFillPreview] = useState<Range | null>(null);
  const [ants, setAnts] = useState<Range | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    kind: "cell" | "row" | "col";
    col?: number;
  } | null>(null);
  const [acIndex, setAcIndex] = useState(0);
  /** An item was chosen with the arrows (a passive list then takes Enter / Tab). */
  const [acPicked, setAcPicked] = useState(false);
  const [acDismissed, setAcDismissed] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ axis: "row" | "col"; index: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [peers, setPeers] = useState<Peer[]>([]);
  /** Polite live region. Two slots, alternated, so the same text twice is still spoken. */
  const [live, setLive] = useState<{ text: string; n: number }>({ text: "", n: 0 });
  const say = useCallback((text: string) => {
    if (text) setLive((l) => ({ text, n: l.n + 1 }));
  }, []);
  /** A key action: the app's toast (with Undo, it is also announced) or the live region. */
  const act = useCallback(
    (text: string) => {
      if (onActionRef.current) onActionRef.current(text);
      else say(text);
    },
    [say, onActionRef],
  );
  /** A short toast that clears itself. */
  const flash = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2200);
  }, []);
  /** View or comment rights: refuse a write and say why. */
  function blockedWrite(): boolean {
    if (!readOnlyRef.current) return false;
    flash(VIEW_ONLY);
    say(VIEW_ONLY);
    return true;
  }
  const [widthDialog, setWidthDialog] = useState<{ cols: number[] } | null>(null);
  /** Data validation for the selected range (an id-form address and the cells it covers). */
  const [validationDialog, setValidationDialog] = useState<ValidationTarget | null>(null);
  /** Composition (IME / dead key) running in the focused cell (cell focus model). */
  const [composing, setComposing] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLInputElement | null>(null);
  const barMirrorRef = useRef<HTMLDivElement | null>(null);
  const nameBoxRef = useRef<HTMLInputElement | null>(null);
  const barPointer = useRef(false);
  const drag = useRef<Drag | null>(null);
  const lastPointer = useRef<string>("mouse");
  const clipRef = useRef<YcsvClip | null>(null);
  const valuesOnlyNext = useRef(false);
  const caretSync = useRef(false);
  const lastTap = useRef<{ t: number; r: number; c: number } | null>(null);
  /** A double-tap opened the editor: swallow the browser's compat mouse events (they would select a word in it). */
  const suppressCompat = useRef(false);
  /** What the last pointerdown hit. With pointer capture, dblclick targets the scroller. */
  const lastDown = useRef<LastDown>(null);
  // ---- geometry ---------------------------------------------------------------
  const widths = useMemo(
    () => columns.map((col) => columnPixels(col, liveWidths, zoom)),
    [columns, liveWidths, zoom],
  );
  const lefts = useMemo(() => columnLefts(widths), [widths]);
  const totalW = lefts[lefts.length - 1] ?? 0;
  // Row heights: the default, a dragged height, or what wrapped text needs.
  const { geo, setLiveRowHeights } = useRowGeometry({
    view,
    columns,
    cellStyles: g.cellStyles,
    values,
    widths,
    zoom,
    rowH,
    hiddenRows,
    merges: g.bounds.merges,
  });
  const frozenH = geo.top(frozen);
  return {
    geo,
    setLiveRowHeights,
    acDismissed,
    acIndex,
    acPicked,
    act,
    ants,
    barMirrorRef,
    barPointer,
    barRef,
    blockedWrite,
    callout,
    caretSync,
    clipRef,
    compact,
    composing,
    drag,
    drop,
    edit,
    editRef,
    fillFor,
    fillPreview,
    flash,
    frozenH,
    hiddenRows,
    inputRef,
    lastDown,
    lastHandleRange,
    lastPointer,
    lastTap,
    lefts,
    live,
    menu,
    nameBoxRef,
    peers,
    rowH,
    rowHeadW,
    say,
    scroll,
    scrollerRef,
    sel,
    selRef,
    setAcDismissed,
    setAcIndex,
    setAcPicked,
    setAnts,
    setCallout,
    setComposing,
    setDrop,
    setEdit,
    setFillFor,
    setFillPreview,
    setLiveWidths,
    setMenu,
    setPeers,
    setScroll,
    setSel,
    setWidthDialog,
    setValidationDialog,
    setZoom,
    suppressCompat,
    toast,
    totalW,
    valuesOnlyNext,
    vv,
    widthDialog,
    validationDialog,
    widths,
    zoom,
  };
}

export type GridCorePart2 = ReturnType<typeof useGridCorePart2>;

export function useGridCorePart3(g: GridCorePart1 & GridCorePart2) {
  const {
    HEAD,
    frozen,
    frozenCols,
    frozenH,
    geo,
    lefts,
    rowCount,
    rowHeadW,
    scroll,
    scrollerRef,
    setScroll,
    widths,
  } = g;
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
  const rowTopInView = (r: number, top = liveTop()) => HEAD + geo.top(r) - (r < frozen ? 0 : top);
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
      else if (vy < HEAD + frozenH) r = geo.at(vy - HEAD);
      else r = geo.at(vy - HEAD + el.scrollTop);
      r = Math.max(-1, Math.min(rowCount - 1, r));
      const inRowHead = vx < rowHeadW;
      const zone =
        r < 0 && inRowHead ? "corner" : r < 0 ? "colhead" : inRowHead ? "rowhead" : "cell";
      // A merge is one cell: a point anywhere in it is its top-left cell.
      const at = zone === "cell" ? mergeAnchor({ r: Math.max(0, r), c }, g.bounds.merges) : null;
      return { zone, r: at ? at.r : Math.max(0, r), c: at ? at.c : c, x: contentX, y: vy };
    },
    [HEAD, colAt, frozenH, frozenW, geo, rowCount, rowHeadW, scrollerRef, g.bounds.merges],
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
      // A merge whose top row is hidden is drawn from its first shown row: reveal that one.
      const m = geo.height(cell.r) === 0 ? mergeAt(g.bounds.merges, cell.r, cell.c) : undefined;
      const row = m
        ? Math.max(
            cell.r,
            firstShownRow(m, (i) => geo.height(i) === 0),
          )
        : cell.r;
      if (row >= frozen) {
        const y = geo.top(row) - frozenH;
        const h = geo.height(row);
        const viewH = el.clientHeight - HEAD - frozenH;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + h > el.scrollTop + viewH) el.scrollTop = y + h - viewH;
      }
      // Render the new window in the same pass as the selection, not a frame later on the scroll event.
      readScroll.current();
    },
    [
      HEAD,
      frozen,
      frozenCols,
      frozenH,
      frozenW,
      g.bounds.merges,
      geo,
      lefts,
      widths,
      rowHeadW,
      scrollerRef,
    ],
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
  }, [scrollerRef, setScroll]);
  return {
    colAt,
    colLeftInView,
    exactScroll,
    frozenW,
    hitTest,
    readScroll,
    rowTopInView,
    scrollIntoView,
    scrollStep,
  };
}

export type GridCorePart3 = ReturnType<typeof useGridCorePart3>;
