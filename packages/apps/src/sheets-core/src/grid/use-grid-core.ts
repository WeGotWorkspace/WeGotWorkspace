// State, geometry, derived values, undo, peers and focus for the SheetGrid.
import { useCallback, useEffect, useMemo, useRef } from "react";
import * as Y from "yjs";
import { columnLetters } from "../model/ops";
import { readRangeRules, resolveRangeRules, type ResolvedRule } from "../model/range-rules";
import type { ColumnValidation } from "../model/view";
import { readPeerSheetPresence, setLocalSheetPresence, type RangeRef } from "../collab/presence";
import { guardedUndo } from "./grid-ops";
import { rangeOf, single, type Cell, type Range, type Selection } from "./selection";
import { RemoteDigest } from "./a11y";
import { Props, User, fileRef } from "./grid-shared";

import {
  useGridCorePart1,
  useGridCorePart2,
  useGridCorePart3,
  type GridCorePart1,
  type Peer,
  type GridCorePart2,
  type GridCorePart3,
} from "./use-grid-core-state";

export function useGridCorePart4(g: GridCorePart1 & GridCorePart2 & GridCorePart3) {
  const {
    awareness,
    book,
    columns,
    doc,
    edit,
    onStepElsewhere,
    rows,
    say,
    sel,
    selRef,
    setPeers,
    setSel,
    sheetId,
    undo,
    user,
    values,
    view,
  } = g;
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
  // Spec §3.3.2: a cell's rule is the last range rule that covers it, else its column's.
  const ruleAt = useMemo(() => {
    const ranges = resolveRangeRules(readRangeRules(view.meta), view.colRefs, view.rowIndex);
    return (r: number, c: number): ColumnValidation | undefined => {
      for (let i = ranges.length - 1; i >= 0; i -= 1) {
        const x = ranges[i] as ResolvedRule;
        if (r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2) return x.rule;
      }
      return columns[c]?.validate;
    };
    // `values` changes whenever the doc does, rules included.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, columns, rows, values]);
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
  }, [undo, sheetId, onStepElsewhere, selRef, setSel]);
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
      const next: Peer[] = [];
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
  }, [awareness, rows, columns, sheetId, setPeers]);
  return {
    colRef,
    columnsRef,
    defs,
    headerName,
    isEmpty,
    rawAt,
    rowsRef,
    ruleAt,
    undoStep,
    valueAt,
  };
}

type GridCorePart4 = ReturnType<typeof useGridCorePart4>;

export function useGridCorePart5(g: GridCorePart1 & GridCorePart2 & GridCorePart3 & GridCorePart4) {
  const {
    announceRemoteEdits,
    awareness,
    columnsRef,
    editRef,
    remoteWindowMs,
    rowsRef,
    say,
    selRef,
    view,
  } = g;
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
  }, [view, columnsRef, editRef, rowsRef, selRef]);
  return {};
}

type GridCorePart5 = ReturnType<typeof useGridCorePart5>;

export function useGridCoreTail(
  g: GridCorePart1 & GridCorePart2 & GridCorePart3 & GridCorePart4 & GridCorePart5,
) {
  const { cellFocus, gridId, inputRef, scrollIntoView, selRef, setSel } = g;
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
  }, [cellFocus, inputRef]);
  /** The latest focusGrid, for timers set at mount (the rows may have loaded since). */
  const focusGridRef = useRef(focusGrid);
  focusGridRef.current = focusGrid;
  const select = useCallback(
    (next: Selection, reveal: Cell | null = next.active) => {
      setSel(next);
      if (reveal) scrollIntoView(reveal);
    },
    [scrollIntoView, setSel],
  );
  return {
    HEAD: g.HEAD,
    HEADER_H: g.HEADER_H,
    acDismissed: g.acDismissed,
    acIndex: g.acIndex,
    acPicked: g.acPicked,
    act: g.act,
    activeCellEl,
    ants: g.ants,
    autoFocus: g.autoFocus,
    barMirrorRef: g.barMirrorRef,
    barPointer: g.barPointer,
    barRef: g.barRef,
    barSlotRef: g.barSlotRef,
    blockedWrite: g.blockedWrite,
    book: g.book,
    bounds: g.bounds,
    merges: g.merges,
    callout: g.callout,
    caretSync: g.caretSync,
    cellFocus,
    cellMeta: g.cellMeta,
    cellStyles: g.cellStyles,
    chromeInset: g.chromeInset,
    clipRef: g.clipRef,
    coarse: g.coarse,
    colAt: g.colAt,
    colCount: g.colCount,
    colLeftInView: g.colLeftInView,
    colRef: g.colRef,
    columns: g.columns,
    compact: g.compact,
    composing: g.composing,
    defs: g.defs,
    ruleAt: g.ruleAt,
    doc: g.doc,
    drag: g.drag,
    drop: g.drop,
    edit: g.edit,
    editRef: g.editRef,
    exactScroll: g.exactScroll,
    fillFor: g.fillFor,
    fillPreview: g.fillPreview,
    flash: g.flash,
    focusGrid,
    focusGridRef,
    frozen: g.frozen,
    frozenCols: g.frozenCols,
    frozenH: g.frozenH,
    frozenW: g.frozenW,
    gridId,
    gridOwnsFocus,
    headRef: g.headRef,
    headerName: g.headerName,
    height: g.height,
    hitTest: g.hitTest,
    inputRef,
    isEmpty: g.isEmpty,
    lastDown: g.lastDown,
    lastHandleRange: g.lastHandleRange,
    lastPointer: g.lastPointer,
    lastTap: g.lastTap,
    lefts: g.lefts,
    live: g.live,
    menu: g.menu,
    nameBoxRef: g.nameBoxRef,
    onOpenColumnSettings: g.onOpenColumnSettings,
    onPasteHeaderRef: g.onPasteHeaderRef,
    onSelectionChange: g.onSelectionChange,
    onStatusChange: g.onStatusChange,
    overscan: g.overscan,
    peers: g.peers,
    rawAt: g.rawAt,
    readOnly: g.readOnly,
    readOnlyRef: g.readOnlyRef,
    readScroll: g.readScroll,
    rootRef,
    rowCount: g.rowCount,
    columnsRef: g.columnsRef,
    hiddenRows: g.hiddenRows,
    manualHiddenRows: g.manualHiddenRows,
    filter: g.filter,
    filteredOut: g.filteredOut,
    filteredRef: g.filteredRef,
    filterKeep: g.filterKeep,
    filterText: g.filterText,
    setFilter: g.setFilter,
    rowsRef: g.rowsRef,
    geo: g.geo,
    rowH: g.rowH,
    rowHeadW: g.rowHeadW,
    rowTopInView: g.rowTopInView,
    rows: g.rows,
    say: g.say,
    scroll: g.scroll,
    scrollIntoView,
    scrollStep: g.scrollStep,
    scrollerRef: g.scrollerRef,
    sel: g.sel,
    selRef,
    select,
    setAcDismissed: g.setAcDismissed,
    setAcIndex: g.setAcIndex,
    setAcPicked: g.setAcPicked,
    setAnts: g.setAnts,
    setCallout: g.setCallout,
    setComposing: g.setComposing,
    setDrop: g.setDrop,
    setEdit: g.setEdit,
    setFillFor: g.setFillFor,
    setFillPreview: g.setFillPreview,
    setLiveRowHeights: g.setLiveRowHeights,
    setLiveWidths: g.setLiveWidths,
    setMenu: g.setMenu,
    setSel,
    setWidthDialog: g.setWidthDialog,
    setValidationDialog: g.setValidationDialog,
    setZoom: g.setZoom,
    sheet: g.sheet,
    sheetId: g.sheetId,
    showStatus: g.showStatus,
    sorted: g.sorted,
    suppressCompat: g.suppressCompat,
    toast: g.toast,
    topInset: g.topInset,
    totalW: g.totalW,
    touchVariant: g.touchVariant,
    undo: g.undo,
    undoStep: g.undoStep,
    valueAt: g.valueAt,
    values: g.values,
    valuesOnlyNext: g.valuesOnlyNext,
    view: g.view,
    vv: g.vv,
    wantFocus,
    widthDialog: g.widthDialog,
    validationDialog: g.validationDialog,
    widths: g.widths,
    zoom: g.zoom,
  };
}

export function useGridCore(props: Props) {
  const p1 = useGridCorePart1(props);
  const p2 = useGridCorePart2({ ...p1 });
  const p3 = useGridCorePart3({ ...p1, ...p2 });
  const p4 = useGridCorePart4({ ...p1, ...p2, ...p3 });
  const p5 = useGridCorePart5({ ...p1, ...p2, ...p3, ...p4 });
  const core = useGridCoreTail({ ...p1, ...p2, ...p3, ...p4, ...p5 });
  const { goToRef } = props;
  const { select } = core;
  useEffect(() => {
    if (!goToRef) return;
    goToRef.current = (cell) => select(single(cell));
    return () => {
      goToRef.current = null;
    };
  }, [goToRef, select]);
  return core;
}

export type GridCore = ReturnType<typeof useGridCore>;
