// Cell editing and formula assist for the SheetGrid.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { listValues } from "../model/validate";
import {
  insertAt,
  refHighlights,
  refText,
  segments,
  signatureAt,
  suggest,
  valueSuggestions,
  wholeColumnWhereValue,
  type RefResolver,
  type Segment,
} from "./formula-assist";
import { writeCells } from "./grid-ops";
import { cycleWithin, single, type Cell, type Dir, type Range } from "./selection";
import { cellPlace } from "./a11y";
import { HEADER_ROW } from "../formula/eval";
import { readSnap } from "./snapshot";
import { EditState } from "./grid-shared";
import type { GridCore } from "./use-grid-core";

export function useGridEditingPart1(g: GridCore) {
  const {
    barRef,
    blockedWrite,
    book,
    bounds,
    caretSync,
    columns,
    defs,
    ruleAt,
    doc,
    edit,
    editRef,
    focusGrid,
    inputRef,
    rawAt,
    readOnlyRef,
    rows,
    say,
    scrollIntoView,
    selRef,
    select,
    setAcDismissed,
    setAcIndex,
    setAnts,
    setEdit,
    setSel,
    sheet,
    sheetId,
  } = g;
  // ---- editing ---------------------------------------------------------------
  const fileFormAt = useCallback(
    (r: number, c: number) => readSnap(book, sheetId).toFile(rawAt(r, c)),
    [doc, rawAt],
  );
  const startEdit = useCallback(
    (
      mode: EditState["mode"],
      initial?: string,
      source: EditState["source"] = "cell",
      listAll = false,
    ) => {
      if (blockedWrite()) return;
      const { r, c } = selRef.current.active;
      if (!rows[r] || !columns[c]) return;
      const draft = initial ?? fileFormAt(r, c);
      const values = listAll ? listValues(ruleAt(r, c)?.list, defs) : null;
      scrollIntoView({ r, c });
      setEdit({
        r,
        c,
        mode,
        draft,
        caret: draft.length,
        picked: 0,
        pickAnchor: null,
        pickCursor: null,
        source,
        listFrom: values ? draft : null,
      });
      setAcDismissed(null);
      // The dropdown opens on the cell's own value.
      setAcIndex(values ? Math.max(0, values.indexOf(draft)) : 0);
      caretSync.current = true;
    },
    [
      rows,
      columns,
      defs,
      ruleAt,
      fileFormAt,
      scrollIntoView,
      caretSync,
      selRef,
      setAcDismissed,
      setAcIndex,
      setEdit,
    ],
  );
  const commit = useCallback(
    (moveDir: Dir | null) => {
      if (readOnlyRef.current) return void setEdit(null);
      const e = editRef.current;
      if (!e) return;
      // Focus moves below; a blur handler must not commit this edit a second time.
      editRef.current = null;
      const snap = readSnap(book, sheetId);
      const rowId = snap.rowIds[e.r];
      const colId = snap.colIds[e.c];
      if (rowId && colId) {
        const value = e.draft.startsWith("=") ? snap.toId(e.draft) : e.draft;
        if (value !== snap.raw(e.r, e.c)) writeCells(sheet, [{ rowId, colId, value }]);
      }
      setEdit(null);
      setAnts(null);
      if (moveDir) {
        const s = selRef.current;
        select(cycleWithin(s, moveDir, bounds));
      }
      focusGrid();
    },
    [doc, bounds, select, focusGrid, editRef, readOnlyRef, selRef, setAnts, setEdit],
  );
  const cancel = useCallback(() => {
    setEdit(null);
    say("Edit cancelled");
    focusGrid();
  }, [focusGrid, say, setEdit]);
  /** Keep the editor's draft pointing at the same rows when peers insert or delete rows. */
  const idDraft = useRef<string | null>(null);
  useEffect(() => {
    idDraft.current =
      edit && edit.draft.startsWith("=") ? readSnap(book, sheetId).toId(edit.draft) : null;
    // Only the draft text matters here.
  }, [edit?.draft, doc]);
  const rowKey = useMemo(() => rows.map((row) => row.rowId).join(","), [rows]);
  const colKey = useMemo(() => columns.map((col) => col.colId).join(","), [columns]);
  const prevShape = useRef({ rowKey, colKey, rows, columns });
  useEffect(() => {
    const before = prevShape.current;
    if (before.rowKey === rowKey && before.colKey === colKey) return;
    prevShape.current = { rowKey, colKey, rows, columns };
    const e = editRef.current;
    if (!e) return;
    // Integration (spike 5's EditBase case): the open editor belongs to a cell by id, not by
    // position. When a peer inserts, deletes or moves rows/columns, follow the cell, so Enter
    // writes where the person started typing. The selection is still positional otherwise.
    const rowId = before.rows[e.r]?.rowId;
    const colId = before.columns[e.c]?.colId;
    const r = rowId === undefined ? -1 : rows.findIndex((row) => row.rowId === rowId);
    const c = colId === undefined ? -1 : columns.findIndex((col) => col.colId === colId);
    if (r < 0 || c < 0) {
      // The cell is gone (a peer deleted its row or column): drop the edit, say so.
      editRef.current = null;
      setEdit(null);
      say("Edit cancelled: someone else deleted this row or column");
      return;
    }
    const draft = idDraft.current ? readSnap(book, sheetId).toFile(idDraft.current) : e.draft;
    if (r === e.r && c === e.c && draft === e.draft) return;
    const next = { ...e, r, c, draft, caret: Math.min(e.caret, draft.length) };
    editRef.current = next;
    setEdit(next);
    if (r !== e.r || c !== e.c) {
      const moved = single({ r, c });
      selRef.current = moved;
      setSel(moved);
    }
  }, [rowKey, colKey, doc, editRef, selRef, setEdit, setSel]);
  // Put the caret where the model says after programmatic changes.
  useLayoutEffect(() => {
    if (!edit || !caretSync.current) return;
    caretSync.current = false;
    const el = edit.source === "bar" ? barRef.current : inputRef.current;
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    el.setSelectionRange(edit.caret, edit.caret);
  }, [edit, barRef, caretSync, inputRef]);
  return { cancel, commit, fileFormAt, startEdit };
}

type GridEditingPart1 = ReturnType<typeof useGridEditingPart1>;

export function useGridEditingTail(g: GridCore & GridEditingPart1) {
  const {
    acDismissed,
    book,
    caretSync,
    colRef,
    columns,
    commit,
    defs,
    ruleAt,
    doc,
    edit,
    editRef,
    headerName,
    say,
    selRef,
    setAcIndex,
    setAcPicked,
    setEdit,
    sheetId,
  } = g;
  const resolver: RefResolver = useCallback(
    (ident: string) => {
      // `@prijs` is this row; a bare column (`prijs`) the whole column.
      const here = ident.startsWith("@");
      const plain = (here ? ident.slice(1) : ident).replaceAll("$", "");
      const unq = plain.startsWith("'")
        ? plain.replace(
            /^'((?:[^']|'')*)'?(\d*)$/,
            (_m, a: string, d: string) => `${a.replaceAll("''", "'")}${d}`,
          )
        : plain;
      const colIdx = columns.findIndex((col) => col.ref === unq || col.ref === plain);
      if (here)
        return colIdx < 0 ? null : { r: editRef.current?.r ?? selRef.current.active.r, c: colIdx };
      const snap = readSnap(book, sheetId);
      if (colIdx >= 0)
        return snap.rowIndex.size === 0 ? null : { r: 0, c: colIdx, r2: snap.rowIndex.size - 1 };
      const id = snap.toId(`=${ident}`);
      const at = id.lastIndexOf("@");
      if (at < 0) return null;
      let col = id.slice(1, at).replace(/^\$/, "");
      if (col.startsWith("'")) col = col.slice(1, -1).replaceAll("''", "'");
      const rowId = id.slice(at + 1).replace(/^\$/, "");
      // `prijs0`: the column names row (#2491), just above row 1.
      const r = rowId === HEADER_ROW ? -1 : snap.rowIndex.get(rowId);
      const c = snap.colRefs.indexOf(col);
      return r === undefined || c < 0 ? null : { r, c };
    },
    [columns, doc, editRef, selRef],
  );
  const segs: Segment[] = useMemo(
    () => (edit ? segments(edit.draft, resolver) : []),
    [edit, resolver],
  );
  const highlights = useMemo(() => refHighlights(segs), [segs]);
  const suggestions = useMemo(() => {
    if (!edit || edit.draft === acDismissed) return null;
    // A column with allowed values completes plain values from that list.
    const values = edit.draft.startsWith("=")
      ? null
      : listValues(ruleAt(edit.r, edit.c)?.list, defs);
    if (values) return valueSuggestions(edit.draft, values, edit.listFrom === edit.draft);
    return suggest(edit.draft, edit.caret, columns, defs);
  }, [edit, acDismissed, columns, defs, ruleAt]);
  const sigHelp = useMemo(() => (edit ? signatureAt(edit.draft, edit.caret) : null), [edit]);
  // `=prijs*2`: a whole column where one value is expected; most likely `@prijs` was meant.
  const isColumnRef = useCallback(
    (ref: string) => columns.some((col) => col.ref === ref),
    [columns],
  );
  const columnHint = useMemo(
    () => (edit ? wholeColumnWhereValue(edit.draft, isColumnRef) : null),
    [edit, isColumnRef],
  );
  useEffect(() => {
    setAcPicked(false);
  }, [suggestions?.token, suggestions?.passive, setAcPicked]);
  const pick = useCallback(
    (range: Range, cursor: Cell, anchor: Cell | null) => {
      const e = editRef.current;
      if (!e) return;
      const text = refText(range, e.r, colRef);
      const next = insertAt(e.draft, e.caret, e.picked, text);
      caretSync.current = true;
      setEdit({
        ...e,
        draft: next.draft,
        caret: next.caret,
        picked: text.length,
        pickCursor: cursor,
        pickAnchor: anchor,
      });
      // The input's value changed under the caret; screen readers do not reliably read that.
      say(
        `${text}, ${range.r1 === range.r2 && range.c1 === range.c2 ? cellPlace(headerName(cursor.c), cursor.r) : "range"}`,
      );
    },
    [colRef, headerName, say, caretSync, editRef, setEdit],
  );
  const acceptSuggestion = useCallback(
    (index: number, moveDir: Dir | null = null) => {
      const e = editRef.current;
      const s = suggestions;
      const item = s?.items[index];
      if (!e || !s || !item) return;
      if (item.kind === "value") {
        // An allowed value is the whole cell: choosing it saves, as a dropdown does.
        editRef.current = { ...e, draft: item.insert };
        setAcIndex(0);
        commit(moveDir);
        return;
      }
      const next = insertAt(e.draft, e.caret, s.token.length, item.insert);
      caretSync.current = true;
      setEdit({ ...e, draft: next.draft, caret: next.caret, picked: 0 });
      setAcIndex(0);
    },
    [suggestions, commit, caretSync, editRef, setAcIndex, setEdit],
  );
  return {
    acceptSuggestion,
    cancel: g.cancel,
    columnHint,
    commit,
    fileFormAt: g.fileFormAt,
    highlights,
    isColumnRef,
    pick,
    resolver,
    segs,
    sigHelp,
    startEdit: g.startEdit,
    suggestions,
  };
}

export function useGridEditing(g: GridCore) {
  const p1 = useGridEditingPart1(g);
  return useGridEditingTail({ ...g, ...p1 });
}

export type GridEditing = ReturnType<typeof useGridEditing>;
