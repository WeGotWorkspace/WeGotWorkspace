import { useCallback, useEffect, useRef } from "react";
import * as Y from "yjs";
import { readPeerSheetPresence, setLocalSheetPresence, type RangeRef } from "../collab/presence";
import { guardedUndo } from "./grid-ops";
import { rangeOf, type Range, type Selection } from "./selection";
import { RemoteDigest } from "./a11y";
import type { User } from "./sheet-grid-types";
import type { GeoCtx } from "./sheet-grid-context";

/** Undo steps that remember their sheet, and the local and peer presence. */
export function useUndoAndPresence(g: GeoCtx) {
  const {
    awareness,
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
  } = g;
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
      const next: GeoCtx["peers"] = [];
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

  return { undoStep };
}

/** Collaborators' joins, leaves and edits as a screen reader digest. */
export function useRemoteDigest(g: GeoCtx) {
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
  }, [view]);

  return { digestRef, peerNames };
}
