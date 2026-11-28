import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import {
  CELL_STYLES,
  readCellStyles,
  readFreeze,
  type CellStyleMap,
  type Freeze,
} from "../model/ops";
import { useSheetData } from "./use-sheet-data";
import { type YcsvClip } from "./clipboard";
import { clampSelection, single, type Cell, type Range, type Selection } from "./selection";
import { loadZoom, useCoarsePointer, useVisualViewport } from "./touch";
import type { Drag, EditState, User } from "./sheet-grid-types";
import type { GridProps, FrameCtx } from "./sheet-grid-context";

/** Chrome band, sheet data, freeze, cell styles, zoom and row height. */
export function useGridFrame(g: GridProps) {
  const { book, chromeInset, focusModel, onRendered, sheetId, valueSource } = g;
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
  const bounds = useMemo(() => ({ rows: rowCount, cols: colCount }), [rowCount, colCount]);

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
  const frozen = Math.max(0, Math.min(freezeRaw.rows, rowCount));
  /** Frozen columns; at least one column keeps scrolling. */
  const frozenCols = Math.max(0, Math.min(freezeRaw.columns, colCount - 1));

  const [cellStyles, setCellStyleMap] = useState<CellStyleMap>(() => readCellStyles(sheet));
  useEffect(() => {
    const meta = view.meta;
    const read = (event: Y.YMapEvent<unknown>) => {
      if (event.keysChanged.has(CELL_STYLES)) setCellStyleMap(readCellStyles(sheet));
    };
    setCellStyleMap(readCellStyles(sheet));
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view, sheet]);

  const vv = useVisualViewport();
  /** Grid zoom (pinch on touch). Per person and device, not in the document. */
  const [zoom, setZoom] = useState(() => (typeof window === "undefined" ? 1 : loadZoom()));
  const rowH = Math.round((coarse ? 40 : 36) * zoom);
  const frozenH = frozen * rowH;

  return {
    barH,
    setBarH,
    topInset,
    coarse,
    HEADER_H,
    HEAD,
    headRef,
    barSlotRef,
    cellFocus,
    doc,
    sheet,
    columns,
    rows,
    values,
    view,
    gridId,
    rowCount,
    colCount,
    bounds,
    freezeRaw,
    setFreezeRaw,
    frozen,
    frozenCols,
    cellStyles,
    setCellStyleMap,
    vv,
    zoom,
    setZoom,
    rowH,
    frozenH,
  };
}

/** Selection, editor, scroll and UI state plus the DOM and gesture refs. */
export function useGridState(g: FrameCtx) {
  const { bounds, coarse, initialSel, vv } = g;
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
  const [menu, setMenu] = useState<{ x: number; y: number; kind: "cell" | "row" | "col" } | null>(
    null,
  );
  const [acIndex, setAcIndex] = useState(0);
  /** An item was chosen with the arrows (a passive list then takes Enter / Tab). */
  const [acPicked, setAcPicked] = useState(false);
  const [acDismissed, setAcDismissed] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ axis: "row" | "col"; index: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [peers, setPeers] = useState<
    { clientId: number; user: User; ranges: Range[]; active: Cell; editing?: boolean }[]
  >([]);
  /** Polite live region. Two slots, alternated, so the same text twice is still spoken. */
  const [live, setLive] = useState<{ text: string; n: number }>({ text: "", n: 0 });
  const say = useCallback((text: string) => {
    if (text) setLive((l) => ({ text, n: l.n + 1 }));
  }, []);
  const [widthDialog, setWidthDialog] = useState<{ cols: number[] } | null>(null);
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
  const lastDown = useRef<{ kind: "handle" } | { kind: "resize"; col: number } | null>(null);

  return {
    selRaw,
    setSel,
    sel,
    selRef,
    edit,
    setEdit,
    editRef,
    scroll,
    setScroll,
    compact,
    rowHeadW,
    fillFor,
    setFillFor,
    callout,
    setCallout,
    lastHandleRange,
    liveWidths,
    setLiveWidths,
    fillPreview,
    setFillPreview,
    ants,
    setAnts,
    menu,
    setMenu,
    acIndex,
    setAcIndex,
    acPicked,
    setAcPicked,
    acDismissed,
    setAcDismissed,
    drop,
    setDrop,
    toast,
    setToast,
    peers,
    setPeers,
    live,
    setLive,
    say,
    widthDialog,
    setWidthDialog,
    composing,
    setComposing,
    scrollerRef,
    inputRef,
    barRef,
    barMirrorRef,
    nameBoxRef,
    barPointer,
    drag,
    lastPointer,
    clipRef,
    valuesOnlyNext,
    caretSync,
    lastTap,
    suppressCompat,
    lastDown,
  };
}
