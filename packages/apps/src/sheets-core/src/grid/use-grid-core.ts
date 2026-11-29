// State, geometry, derived values, undo, peers and focus for the SheetGrid.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import {
  CELL_STYLES,
  columnLetters,
  readCellStyles,
  readFreeze,
  type CellStyleMap,
  type Freeze,
} from "../model/ops";
import { readPeerSheetPresence, setLocalSheetPresence, type RangeRef } from "../collab/presence";
import { useSheetData } from "./use-sheet-data";
import { type YcsvClip } from "./clipboard";
import { guardedUndo, readSorted, type SortedBy } from "./grid-ops";
import {
  clampSelection,
  rangeOf,
  single,
  type Cell,
  type Range,
  type Selection,
} from "./selection";
import { RemoteDigest } from "./a11y";
import { loadZoom, useCoarsePointer, useVisualViewport } from "./touch";
import { DEFAULT_W, Drag, EditState, Hit, Props, User, VIEW_ONLY, fileRef } from "./grid-shared";

export function useGridCore({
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
}: Props) {
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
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
  /** A key action: the app's toast (with Undo, it is also announced) or the live region. */
  const act = useCallback(
    (text: string) => {
      if (onActionRef.current) onActionRef.current(text);
      else say(text);
    },
    [say],
  );
  /** View or comment rights: refuse a write and say why. */
  function blockedWrite(): boolean {
    if (!readOnlyRef.current) return false;
    flash(VIEW_ONLY);
    say(VIEW_ONLY);
    return true;
  }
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

  // ---- geometry ---------------------------------------------------------------
  const widths = useMemo(
    () =>
      columns.map((col) => Math.round((liveWidths[col.colId] ?? col.width ?? DEFAULT_W) * zoom)),
    [columns, liveWidths, zoom],
  );
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = 0;
    for (const w of widths) {
      out.push(x);
      x += w;
    }
    out.push(x);
    return out;
  }, [widths]);
  const totalW = lefts[lefts.length - 1] ?? 0;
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
  const rowTopInView = (r: number, top = liveTop()) =>
    r < frozen ? HEAD + r * rowH : HEAD + frozenH + (r - frozen) * rowH - top;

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
      else if (vy < HEAD + frozenH) r = Math.floor((vy - HEAD) / rowH);
      else r = frozen + Math.floor((vy - HEAD - frozenH + el.scrollTop) / rowH);
      r = Math.max(-1, Math.min(rowCount - 1, r));
      const inRowHead = vx < rowHeadW;
      const zone =
        r < 0 && inRowHead ? "corner" : r < 0 ? "colhead" : inRowHead ? "rowhead" : "cell";
      return { zone, r: Math.max(0, r), c, x: contentX, y: vy };
    },
    [HEAD, colAt, frozen, frozenH, frozenW, rowCount, rowH, rowHeadW],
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
      if (cell.r >= frozen) {
        const y = (cell.r - frozen) * rowH;
        const viewH = el.clientHeight - HEAD - frozenH;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + rowH > el.scrollTop + viewH) el.scrollTop = y + rowH - viewH;
      }
      // Render the new window in the same pass as the selection, not a frame later on the scroll event.
      readScroll.current();
    },
    [HEAD, frozen, frozenCols, frozenH, frozenW, lefts, rowH, widths, rowHeadW],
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
  }, []);

  // ---- derived ---------------------------------------------------------------
  const colRef = useCallback(
    (c: number) => fileRef(columns[c]?.ref ?? columnLetters(c + 1)),
    [columns],
  );
  /** Column name as a screen reader user hears it in announcements. */
  const headerName = useCallback(
    (c: number) => columns[c]?.name ?? columns[c]?.ref ?? `column ${c + 1}`,
    [columns],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const rawAt = useCallback(
    (r: number, c: number) => view.rawById(rows[r]?.rowId ?? "", columns[c]?.colId ?? ""),
    [view, rows, columns],
  );
  const valueAt = useCallback(
    (r: number, c: number) => values.get(`${columns[c]?.ref ?? ""}@${rows[r]?.rowId ?? ""}`),
    [values, rows, columns],
  );
  const isEmpty = useCallback((r: number, c: number) => rawAt(r, c) === "", [rawAt]);
  // Top-level defs merged with the sheet's own; `values` changes whenever the doc does.
  const defs = useMemo(() => book.defs(sheetId), [book, sheetId, values]);

  // ---- undo ------------------------------------------------------------------
  // One manager per person for the workbook (props). A step remembers its tab and selection;
  // undoing a step of another tab switches to it (Google Sheets does the same).
  useEffect(() => {
    const added = (event: { stackItem: { meta: Map<string, unknown> } }) => {
      if (event.stackItem.meta.has("sheet")) return;
      event.stackItem.meta.set("sel", selRef.current);
      event.stackItem.meta.set("sheet", sheetId);
    };
    const popped = (event: { stackItem: { meta: Map<string, unknown> } }) => {
      const s = event.stackItem.meta.get("sel") as Selection | undefined;
      const at = event.stackItem.meta.get("sheet") as string | undefined;
      if (at && at !== sheetId) onStepElsewhere?.(at, s);
      else if (s) setSel(s);
    };
    undo.on("stack-item-added", added);
    undo.on("stack-item-popped", popped);
    return () => {
      undo.off("stack-item-added", added);
      undo.off("stack-item-popped", popped);
    };
  }, [undo, sheetId, onStepElsewhere]);
  const undoStep = useCallback(() => {
    if (!undo.canUndo()) return;
    const result = guardedUndo(doc, undo);
    if (result === "dropped")
      say("Can't undo: someone else moved or deleted that row or column since");
    else say("Undone");
  }, [doc, undo]);

  // ---- awareness (peers) -----------------------------------------------------
  // Spike 5's presence payload on the real collab session, with spike 6's ranges and the tab.
  useEffect(() => {
    if (!awareness || !user) return;
    const active = rows[sel.active.r];
    const col = columns[sel.active.c];
    if (awareness.getLocalState()?.user === undefined) awareness.setLocalStateField("user", user);
    const ranges: RangeRef[] = [];
    for (const range of sel.ranges) {
      const a = rows[range.r1]?.rowId;
      const b = rows[range.r2]?.rowId;
      const ca = columns[range.c1]?.colId;
      const cb = columns[range.c2]?.colId;
      if (a && b && ca && cb && (a !== b || ca !== cb))
        ranges.push({ anchor: { rowId: a, colId: ca }, head: { rowId: b, colId: cb } });
    }
    setLocalSheetPresence(awareness, {
      sheetId,
      active: active && col ? { rowId: active.rowId, colId: col.colId } : null,
      ranges,
      editing: !!edit,
    });
  }, [awareness, user, sel, rows, columns, sheetId, !!edit]);
  useEffect(() => {
    if (!awareness) return;
    const read = () => {
      const rowIdx = new Map(rows.map((row, i) => [row.rowId, i]));
      const colIdx = new Map(columns.map((col, i) => [col.colId, i]));
      const next: typeof peers = [];
      for (const peer of readPeerSheetPresence(awareness)) {
        if (peer.sheetId !== sheetId || !peer.active) continue;
        const r = rowIdx.get(peer.active.rowId);
        const c = colIdx.get(peer.active.colId);
        if (r === undefined || c === undefined) continue;
        const ranges: Range[] = [];
        for (const x of peer.ranges) {
          const a = rowIdx.get(x.anchor.rowId);
          const b = rowIdx.get(x.head.rowId);
          const ca = colIdx.get(x.anchor.colId);
          const cb = colIdx.get(x.head.colId);
          if (a !== undefined && b !== undefined && ca !== undefined && cb !== undefined)
            ranges.push(rangeOf({ r: a, c: ca }, { r: b, c: cb }));
        }
        next.push({
          clientId: peer.clientId,
          user: { id: String(peer.clientId), name: peer.name, color: peer.color },
          ranges,
          active: { r, c },
          editing: peer.editing,
        });
      }
      setPeers(next);
    };
    awareness.on("change", read);
    read();
    return () => awareness.off("change", read);
  }, [awareness, rows, columns, sheetId]);

  // ---- remote changes → screen reader digest (spike 8) ---------------------------
  const digestRef = useRef<RemoteDigest | null>(null);
  useEffect(() => {
    const d = new RemoteDigest(say, { windowMs: remoteWindowMs, cellEdits: announceRemoteEdits });
    digestRef.current = d;
    return () => d.dispose();
  }, [say, remoteWindowMs, announceRemoteEdits]);
  const peerNames = useRef(new Map<number, string>());
  useEffect(() => {
    if (!awareness) return;
    const seen = peerNames.current;
    awareness.getStates().forEach((st, id) => {
      const name = (st as { user?: User }).user?.name;
      if (name && id !== awareness.clientID) seen.set(id, name);
    });
    const onChange = ({
      added,
      updated,
      removed,
    }: {
      added: number[];
      updated: number[];
      removed: number[];
    }) => {
      for (const id of [...added, ...updated]) {
        if (id === awareness.clientID) continue;
        const name = (awareness.getStates().get(id) as { user?: User } | undefined)?.user?.name;
        if (name && !seen.has(id)) {
          seen.set(id, name);
          digestRef.current?.push({ kind: "join", who: name });
        }
      }
      for (const id of removed) {
        const name = seen.get(id);
        if (name) digestRef.current?.push({ kind: "leave", who: name });
        seen.delete(id);
      }
    };
    awareness.on("change", onChange);
    return () => awareness.off("change", onChange);
  }, [awareness]);
  // Spike 8's digest on spike 9's layout: this sheet's order arrays and row data.
  useEffect(() => {
    const p = view.parts;
    const author = (tr: Y.Transaction) => {
      for (const [client, clock] of tr.afterState) {
        if ((tr.beforeState.get(client) ?? 0) < clock)
          return peerNames.current.get(client) ?? "Someone";
      }
      return "Someone";
    };
    const onRows = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => {
      if (tr.local) return;
      const who = author(tr);
      const act = selRef.current.active;
      const activeRowId = rowsRef.current[act.r]?.rowId;
      const activeColId = columnsRef.current[act.c]?.colId;
      let cells = 0;
      let inserted = 0;
      let deleted = 0;
      for (const ev of events) {
        if (ev.target === p.rowData) {
          // Rows by id: an added key is an inserted row, a removed key a deleted row.
          for (const key of (ev as Y.YMapEvent<unknown>).keysChanged) {
            if (p.rowData.has(key)) inserted += 1;
            else deleted += 1;
          }
        } else if (ev.target instanceof Y.Map && ev.target.parent === p.rowData) {
          const rowId = ev.path[0] as string;
          for (const key of (ev as Y.YMapEvent<unknown>).keysChanged) {
            if (rowId === activeRowId && key === activeColId && !editRef.current) {
              const raw = String(ev.target.get(key) ?? "");
              digestRef.current?.push({
                kind: "here",
                who,
                place: "this cell",
                value: raw.startsWith("=") ? "a formula" : raw,
              });
            } else cells += 1;
          }
        }
      }
      if (inserted || deleted) digestRef.current?.push({ kind: "rows", who, inserted, deleted });
      if (cells) digestRef.current?.push({ kind: "cells", who, count: cells });
    };
    const onCols = (ev: Y.YMapEvent<Y.Map<unknown>>, tr: Y.Transaction) => {
      if (tr.local) return;
      let inserted = 0;
      let deleted = 0;
      for (const key of ev.keysChanged) {
        if (p.colData.has(key)) inserted += 1;
        else deleted += 1;
      }
      if (inserted || deleted)
        digestRef.current?.push({ kind: "cols", who: author(tr), inserted, deleted });
    };
    p.rowData.observeDeep(onRows);
    p.colData.observe(onCols);
    return () => {
      p.rowData.unobserveDeep(onRows);
      p.colData.unobserve(onCols);
    };
  }, [view]);

  // ---- focus helpers -----------------------------------------------------------
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** The grid (not the formula bar or name box) owns focus, or should get it back after a re-render. */
  const gridOwnsFocus = useRef(false);
  /** focusGrid() was called; the next render must put focus on the active cell. */
  const wantFocus = useRef(false);
  const activeCellEl = () =>
    document.getElementById(`${gridId}-cell-${selRef.current.active.r}-${selRef.current.active.c}`);
  const focusGrid = useCallback(() => {
    gridOwnsFocus.current = true;
    if (!cellFocus) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    // Cell focus: focus the active gridcell now; the layout effect below repeats it after the render.
    wantFocus.current = true;
    const el = activeCellEl();
    el?.focus({ preventScroll: true });
    if (el && document.activeElement === el) wantFocus.current = false;
    // gridId and selRef are stable.
  }, [cellFocus]);
  /** The latest focusGrid, for timers set at mount (the rows may have loaded since). */
  const focusGridRef = useRef(focusGrid);
  focusGridRef.current = focusGrid;
  const flash = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2200);
  }, []);

  const select = useCallback(
    (next: Selection, reveal: Cell | null = next.active) => {
      setSel(next);
      if (reveal) scrollIntoView(reveal);
    },
    [scrollIntoView],
  );

  return {
    HEAD,
    HEADER_H,
    acDismissed,
    acIndex,
    acPicked,
    act,
    activeCellEl,
    ants,
    autoFocus,
    barMirrorRef,
    barPointer,
    barRef,
    barSlotRef,
    blockedWrite,
    book,
    bounds,
    callout,
    caretSync,
    cellFocus,
    cellStyles,
    chromeInset,
    clipRef,
    coarse,
    colAt,
    colCount,
    colLeftInView,
    colRef,
    columns,
    compact,
    composing,
    defs,
    doc,
    drag,
    drop,
    edit,
    editRef,
    exactScroll,
    fillFor,
    fillPreview,
    flash,
    focusGrid,
    focusGridRef,
    frozen,
    frozenCols,
    frozenH,
    frozenW,
    gridId,
    gridOwnsFocus,
    headRef,
    headerName,
    height,
    hitTest,
    inputRef,
    isEmpty,
    lastDown,
    lastHandleRange,
    lastPointer,
    lastTap,
    lefts,
    live,
    menu,
    nameBoxRef,
    onSelectionChange,
    onStatusChange,
    overscan,
    peers,
    rawAt,
    readOnly,
    readOnlyRef,
    readScroll,
    rootRef,
    rowCount,
    rowH,
    rowHeadW,
    rowTopInView,
    rows,
    say,
    scroll,
    scrollIntoView,
    scrollStep,
    scrollerRef,
    sel,
    selRef,
    select,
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
    setSel,
    setWidthDialog,
    setZoom,
    sheet,
    sheetId,
    showStatus,
    sorted,
    suppressCompat,
    toast,
    topInset,
    totalW,
    touchVariant,
    undo,
    undoStep,
    valueAt,
    values,
    valuesOnlyNext,
    view,
    vv,
    wantFocus,
    widthDialog,
    widths,
    zoom,
  };
}

export type GridCore = ReturnType<typeof useGridCore>;
