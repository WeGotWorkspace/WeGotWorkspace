import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  insertAt,
  refHighlights,
  refText,
  segments,
  signatureAt,
  suggest,
  type RefResolver,
  type Segment,
} from "./formula-assist";
import { writeCells } from "./grid-ops";
import { cycleWithin, single, type Cell, type Dir, type Range, type Selection } from "./selection";
import { cellPlace } from "./a11y";
import { readSnap } from "./snapshot";
import type { EditState } from "./sheet-grid-types";
import type { CollabCtx, EditorCtx } from "./sheet-grid-context";

/** Focus helpers, selection, and the cell editor (start, commit, cancel, follow peers). */
export function useGridEditor(g: CollabCtx) {
  const {
    barRef,
    book,
    bounds,
    caretSync,
    cellFocus,
    columns,
    doc,
    edit,
    editRef,
    gridId,
    inputRef,
    rawAt,
    rows,
    say,
    scrollIntoView,
    selRef,
    setAcDismissed,
    setAcIndex,
    setAnts,
    setEdit,
    setSel,
    setToast,
    sheet,
    sheetId,
  } = g;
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

  // ---- editing ---------------------------------------------------------------
  const fileFormAt = useCallback(
    (r: number, c: number) => readSnap(book, sheetId).toFile(rawAt(r, c)),
    [doc, rawAt],
  );

  const startEdit = useCallback(
    (mode: EditState["mode"], initial?: string, source: EditState["source"] = "cell") => {
      const { r, c } = selRef.current.active;
      if (!rows[r] || !columns[c]) return;
      const draft = initial ?? fileFormAt(r, c);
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
      });
      setAcDismissed(null);
      setAcIndex(0);
      caretSync.current = true;
    },
    [rows, columns, fileFormAt, scrollIntoView],
  );

  const commit = useCallback(
    (moveDir: Dir | null) => {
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
    [doc, bounds, select, focusGrid],
  );

  const cancel = useCallback(() => {
    setEdit(null);
    say("Edit cancelled");
    focusGrid();
  }, [focusGrid, say]);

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
  }, [rowKey, colKey, doc]);

  // Put the caret where the model says after programmatic changes.
  useLayoutEffect(() => {
    if (!edit || !caretSync.current) return;
    caretSync.current = false;
    const el = edit.source === "bar" ? barRef.current : inputRef.current;
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    el.setSelectionRange(edit.caret, edit.caret);
  }, [edit]);

  return {
    rootRef,
    gridOwnsFocus,
    wantFocus,
    activeCellEl,
    focusGrid,
    flash,
    select,
    fileFormAt,
    startEdit,
    commit,
    cancel,
    idDraft,
    rowKey,
    colKey,
    prevShape,
  };
}

/** Formula references, highlights, suggestions, signature help and pointing. */
export function useFormulaAssist(g: EditorCtx) {
  const {
    acDismissed,
    book,
    caretSync,
    colRef,
    columns,
    defs,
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
      const plain = ident.replaceAll("$", "");
      const unq = plain.startsWith("'")
        ? plain.replace(
            /^'((?:[^']|'')*)'?(\d*)$/,
            (_m, a: string, d: string) => `${a.replaceAll("''", "'")}${d}`,
          )
        : plain;
      const colIdx = columns.findIndex((col) => col.ref === unq || col.ref === plain);
      if (colIdx >= 0) return { r: editRef.current?.r ?? selRef.current.active.r, c: colIdx };
      const snap = readSnap(book, sheetId);
      const id = snap.toId(`=${ident}`);
      const at = id.lastIndexOf("@");
      if (at < 0) return null;
      let col = id.slice(1, at).replace(/^\$/, "");
      if (col.startsWith("'")) col = col.slice(1, -1).replaceAll("''", "'");
      const rowId = id.slice(at + 1).replace(/^\$/, "");
      const r = snap.rowIndex.get(rowId);
      const c = snap.colRefs.indexOf(col);
      return r === undefined || c < 0 ? null : { r, c };
    },
    [columns, doc],
  );

  const segs: Segment[] = useMemo(
    () => (edit ? segments(edit.draft, resolver) : []),
    [edit, resolver],
  );
  const highlights = useMemo(() => refHighlights(segs), [segs]);
  const suggestions = useMemo(() => {
    if (!edit || edit.draft === acDismissed) return null;
    return suggest(edit.draft, edit.caret, columns, defs);
  }, [edit, acDismissed, columns, defs]);
  const sigHelp = useMemo(() => (edit ? signatureAt(edit.draft, edit.caret) : null), [edit]);
  useEffect(() => {
    setAcPicked(false);
  }, [suggestions?.token, suggestions?.passive]);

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
    [colRef, headerName, say],
  );

  const acceptSuggestion = useCallback(
    (index: number) => {
      const e = editRef.current;
      const s = suggestions;
      const item = s?.items[index];
      if (!e || !s || !item) return;
      const next = insertAt(e.draft, e.caret, s.token.length, item.insert);
      caretSync.current = true;
      setEdit({ ...e, draft: next.draft, caret: next.caret, picked: 0 });
      setAcIndex(0);
    },
    [suggestions],
  );

  return { resolver, segs, highlights, suggestions, sigHelp, pick, acceptSuggestion };
}
