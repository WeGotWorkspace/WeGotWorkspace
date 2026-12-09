// Keyboard handling and the docked phone editor for the SheetGrid.
import { type KeyboardEvent } from "react";
import { listValues } from "../model/validate";
import { insertAt, wantsRef } from "./formula-assist";
import {
  cycleWithin,
  dataEdge,
  extend,
  extendTo,
  extendToEdge,
  isWholeCols,
  isWholeRows,
  lastRange,
  move,
  rangeOf,
  selectAll,
  selectCols,
  selectRows,
  single,
  step,
  type Dir,
  type Selection,
} from "./selection";
import { cellPlace, presenceSpeech } from "./a11y";
import { EditState, isMac, modKey } from "./grid-shared";
import { linkKey } from "./links";
import type { GridCore } from "./use-grid-core";
import { readSnap } from "./snapshot";
import { checkKey, isCheckCell, isCheckRaw } from "./checkbox-pointer";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";

export function useGridKeyboardPart1(g: GridCore & GridEditing & GridEdits & GridMenu) {
  const { HEAD, frozenH, rowH, scroll } = g;
  // ---- keyboard --------------------------------------------------------------
  const pageRows = Math.max(1, Math.floor((scroll.h - HEAD - frozenH) / rowH) - 1);
  return { pageRows };
}

type GridKeyboardPart1 = ReturnType<typeof useGridKeyboardPart1>;

export function useGridKeyboardPart2(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboardPart1,
) {
  const {
    ants,
    bounds,
    clearRanges,
    clipRef,
    colCount,
    colLeftInView,
    defs,
    ruleAt,
    deleteSelectedCols,
    deleteSelectedRows,
    fillCopy,
    gridOwnsFocus,
    headerName,
    insertColsAt,
    insertRowsAt,
    isEmpty,
    moveSelected,
    nameBoxRef,
    openMenuAt,
    pageRows,
    pasteFromMenu,
    peers,
    geo,
    rowCount,
    rowTopInView,
    say,
    scrollerRef,
    selRef,
    select,
    setAnts,
    startEdit,
    undo,
    undoStep,
    valuesOnlyNext,
  } = g;
  const navKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const s = selRef.current;
    const mod = modKey(e);
    const arrow: Record<string, Dir> = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
    };
    const dir = arrow[e.key];
    if (dir && e.altKey && e.shiftKey && !mod) {
      e.preventDefault();
      if (dir === "up" || dir === "down") moveSelected("row", dir === "up" ? -1 : 1);
      else moveSelected("col", dir === "left" ? -1 : 1);
      return;
    }
    if (dir) {
      e.preventDefault();
      if (e.altKey && dir === "down" && !mod && !e.shiftKey) {
        // ⌥↓ opens the cell's allowed values, as the dropdown does.
        if (listValues(ruleAt(s.active.r, s.active.c)?.list, defs))
          startEdit("edit", undefined, "cell", true);
        return;
      }
      if (e.altKey) return;
      let next: Selection;
      if (mod && e.shiftKey) next = extendToEdge(s, dir, bounds, isEmpty);
      else if (mod) next = single(dataEdge(s.active, dir, bounds, isEmpty));
      else if (e.shiftKey) next = extend(s, dir, bounds);
      else next = move(s, dir, bounds);
      const range = lastRange(next);
      const corner = e.shiftKey
        ? {
            r: next.anchor.r === range.r1 ? range.r2 : range.r1,
            c: next.anchor.c === range.c1 ? range.c2 : range.c1,
          }
        : next.active;
      select(next, corner);
      return;
    }
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.altKey && e.shiftKey && e.code === "KeyP") {
      // "Where is everyone?" Peer carets are never announced as they move; this asks.
      e.preventDefault();
      say(
        presenceSpeech(
          peers.map((p) => ({
            name: p.user.name,
            place: cellPlace(headerName(p.active.c), p.active.r),
          })),
        ),
      );
      return;
    }
    if (e.key === "F6") {
      // Leave the sheet without a pointer: Tab moves between cells, so F6 moves between regions.
      e.preventDefault();
      gridOwnsFocus.current = false;
      nameBoxRef.current?.focus();
      nameBoxRef.current?.select();
      return;
    }
    if (e.ctrlKey && !e.metaKey && k === "g") {
      e.preventDefault();
      gridOwnsFocus.current = false;
      nameBoxRef.current?.focus();
      nameBoxRef.current?.select();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      select(cycleWithin(s, e.shiftKey ? "left" : "right", bounds));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) select(cycleWithin(s, "up", bounds));
      else startEdit("edit");
    } else if (e.key === "F2") {
      e.preventDefault();
      startEdit("edit");
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      clearRanges(s.ranges);
    } else if (e.key === "Escape") {
      if (ants) {
        e.preventDefault();
        setAnts(null);
        clipRef.current = null;
      }
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const target = mod
        ? e.key === "Home"
          ? { r: 0, c: 0 }
          : { r: rowCount - 1, c: colCount - 1 }
        : { r: s.active.r, c: e.key === "Home" ? 0 : colCount - 1 };
      select(e.shiftKey ? extendTo(s, target) : single(target), target);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      const delta = e.key === "PageDown" ? pageRows : -pageRows;
      const target = { r: Math.max(0, Math.min(rowCount - 1, s.active.r + delta)), c: s.active.c };
      select(e.shiftKey ? extendTo(s, target) : single(target), target);
    } else if (mod && k === "a") {
      e.preventDefault();
      select(selectAll(bounds, s.active), null);
    } else if (mod && k === "z") {
      e.preventDefault();
      if (e.shiftKey) {
        if (undo.canRedo()) say("Redone");
        undo.redo();
      } else undoStep();
    } else if (mod && k === "y" && !isMac) {
      e.preventDefault();
      if (undo.canRedo()) say("Redone");
      undo.redo();
    } else if (mod && k === "d") {
      e.preventDefault();
      fillCopy("down");
    } else if (mod && k === "r") {
      e.preventDefault();
      fillCopy("right");
    } else if (e.shiftKey && e.key === " ") {
      e.preventDefault();
      const range = lastRange(s);
      select(selectRows(range.r1, range.r2, bounds, s.active.c), null);
    } else if (e.ctrlKey && e.key === " ") {
      e.preventDefault();
      const range = lastRange(s);
      select(selectCols(range.c1, range.c2, bounds, s.active.r), null);
    } else if (mod && e.shiftKey && k === "v") {
      // The paste event that follows carries the data; remember the flavour. Some
      // browsers send no paste event for this chord: then read the clipboard ourselves.
      valuesOnlyNext.current = true;
      window.setTimeout(() => {
        if (!valuesOnlyNext.current) return;
        valuesOnlyNext.current = false;
        void pasteFromMenu(true);
      }, 60);
    } else if (mod && e.altKey && (e.key === "=" || e.code === "Equal")) {
      e.preventDefault();
      const range = lastRange(s);
      if (isWholeCols(range, bounds) && !isWholeRows(range, bounds))
        insertColsAt(range.c1, range.c2 - range.c1 + 1);
      else insertRowsAt(range.r1, range.r2 - range.r1 + 1);
    } else if (mod && e.altKey && (e.key === "-" || e.code === "Minus")) {
      e.preventDefault();
      const range = lastRange(s);
      if (isWholeCols(range, bounds) && !isWholeRows(range, bounds)) deleteSelectedCols();
      else deleteSelectedRows();
    } else if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
      e.preventDefault();
      const rect = scrollerRef.current?.getBoundingClientRect();
      const x = (rect?.left ?? 0) + colLeftInView(s.active.c) + 8;
      const y = (rect?.top ?? 0) + rowTopInView(s.active.r) + geo.height(s.active.r);
      const range = lastRange(s);
      openMenuAt(
        x,
        y,
        isWholeRows(range, bounds) ? "row" : isWholeCols(range, bounds) ? "col" : "cell",
      );
    }
  };
  return { navKey };
}

type GridKeyboardPart2 = ReturnType<typeof useGridKeyboardPart2>;

export function useGridKeyboardPart3(
  g: GridCore & GridEditing & GridEdits & GridMenu & GridKeyboardPart1 & GridKeyboardPart2,
) {
  const {
    acIndex,
    acPicked,
    acceptSuggestion,
    blockedWrite,
    book,
    bounds,
    cancel,
    caretSync,
    cellMeta,
    columns,
    commit,
    composing,
    defs,
    ruleAt,
    editRef,
    focusGrid,
    navKey,
    pick,
    resolver,
    rows,
    say,
    scrollIntoView,
    selRef,
    select,
    sheetId,
    setAcDismissed,
    setAcIndex,
    setAcPicked,
    setEdit,
    startEdit,
    suggestions,
    toggleChecks,
  } = g;
  /** Space ticks the active yes/no cell (and the selection it is part of). */
  const spaceChecks = (e: KeyboardEvent<HTMLElement>) => {
    const at = selRef.current.active;
    if (editRef.current) return false;
    const snap = readSnap(book, sheetId);
    if (!isCheckCell(columns, cellMeta, snap.rowIds[at.r], at.c)) return false;
    // Space only ticks a cell drawn as a checkbox (or a formula, which it must not overwrite).
    const raw = snap.raw(at.r, at.c);
    return checkKey(e, isCheckRaw(raw) || raw.startsWith("="), () => toggleChecks(at));
  };
  const editKey = (e: KeyboardEvent<HTMLInputElement>, cur: EditState) => {
    if (
      e.key === "ArrowDown" &&
      e.altKey &&
      !e.shiftKey &&
      !modKey(e) &&
      !cur.draft.startsWith("=") &&
      listValues(ruleAt(cur.r, cur.c)?.list, defs)
    ) {
      e.preventDefault();
      setAcDismissed(null);
      setEdit({ ...cur, listFrom: cur.draft });
      return;
    }
    const ac = suggestions;
    if (ac && ac.items.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = ac.items.length;
        // The first arrow on an unasked-for list picks its first item.
        if (ac.passive && !acPicked) setAcIndex(e.key === "ArrowDown" ? 0 : n - 1);
        else setAcIndex((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
        setAcPicked(true);
        return;
      }
      if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && (!ac.passive || acPicked)) {
        e.preventDefault();
        acceptSuggestion(
          Math.min(acIndex, ac.items.length - 1),
          e.key === "Tab" ? (e.shiftKey ? "left" : "right") : "down",
        );
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAcDismissed(cur.draft);
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.altKey) return;
      commit(e.shiftKey ? "up" : "down");
    } else if (e.key === "Tab") {
      e.preventDefault();
      commit(e.shiftKey ? "left" : "right");
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (e.key === "F2") {
      e.preventDefault();
      setEdit({ ...cur, mode: cur.mode === "enter" ? "edit" : "enter" });
      say(
        cur.mode === "enter" ? "Edit mode: arrows move the caret" : "Point mode: arrows pick cells",
      );
    } else if (e.key.startsWith("Arrow")) {
      const dir = (
        { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" } as const
      )[e.key as "ArrowUp"];
      const pointing =
        wantsRef(cur.draft, cur.caret, cur.picked) && (cur.mode === "enter" || cur.picked > 0);
      if (pointing) {
        e.preventDefault();
        const from = cur.pickCursor ?? { r: cur.r, c: cur.c };
        if (e.shiftKey) {
          const anchor = cur.pickAnchor ?? from;
          const to = step(from, dir, bounds);
          pick(rangeOf(anchor, to), to, anchor);
        } else {
          const to = step(from, dir, bounds);
          pick(rangeOf(to, to), to, to);
        }
        return;
      }
      if (cur.mode === "enter") {
        e.preventDefault();
        commit(dir);
      }
    }
  };
  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>, source: "cell" | "bar") => {
    if (e.nativeEvent.isComposing) return;
    const cur = editRef.current;
    if (cur) editKey(e, cur);
    else if (source === "cell" && !spaceChecks(e)) navKey(e);
    else if (e.key === "Escape" || e.key === "F6") {
      e.preventDefault();
      focusGrid();
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit("edit", undefined, "bar");
    }
  };
  /** Cell focus model: keys on the focused gridcell go through the same navigation map. */
  const onCellKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.key === "Dead" || e.key === "Process") return;
    if (spaceChecks(e)) return;
    const { r, c } = selRef.current.active;
    if (!modKey(e) || !linkKey(e, g.fileFormAt(r, c), startEdit))
      navKey(e as unknown as KeyboardEvent<HTMLInputElement>);
  };
  /**
   * Cell focus model: text arrived in the focused cell (typing, IME, dead key, dictation).
   * Move it into the real editor. During a composition wait for compositionend, so the IME
   * finishes in the cell and its result becomes the draft.
   */
  const onCellInput = (el: HTMLDivElement, compositionEnded = false) => {
    if (composing && !compositionEnded) return;
    const text = el.textContent ?? "";
    if (!text) return;
    el.textContent = "";
    if (blockedWrite()) return;
    const { r, c } = selRef.current.active;
    if (!rows[r] || !columns[c]) return;
    scrollIntoView({ r, c });
    setEdit({
      r,
      c,
      mode: "enter",
      draft: text,
      caret: text.length,
      picked: 0,
      pickAnchor: null,
      pickCursor: null,
      source: "cell",
    });
    setAcDismissed(null);
    setAcIndex(0);
    caretSync.current = true;
  };
  const goTo = (text: string) => {
    const parts = text.trim().split(":");
    const a = parts[0] ? resolver(parts[0]) : null;
    const b = parts[1] ? resolver(parts[1]) : a;
    if (!a || !b) {
      say(`${text} not found`);
      return;
    }
    select({ active: a, anchor: a, ranges: [rangeOf(a, b)] }, a);
    focusGrid();
  };
  return { goTo, onCellInput, onCellKeyDown, onInputKeyDown };
}

type GridKeyboardPart3 = ReturnType<typeof useGridKeyboardPart3>;

export function useGridKeyboardTail(
  g: GridCore &
    GridEditing &
    GridEdits &
    GridMenu &
    GridKeyboardPart1 &
    GridKeyboardPart2 &
    GridKeyboardPart3,
) {
  const {
    blockedWrite,
    caretSync,
    columns,
    compact,
    edit,
    editRef,
    rows,
    scrollIntoView,
    selRef,
    setAcDismissed,
    setAcIndex,
    setEdit,
    sigHelp,
    vv,
  } = g;
  const onInputChange = (value: string, caret: number, source: "cell" | "bar") => {
    const cur = editRef.current;
    if (!cur) {
      if (blockedWrite()) return;
      // First keystroke over a cell replaces it (type-to-replace).
      const { r, c } = selRef.current.active;
      if (!rows[r] || !columns[c]) return;
      scrollIntoView({ r, c });
      setEdit({
        r,
        c,
        mode: source === "bar" ? "edit" : "enter",
        draft: value,
        caret,
        picked: 0,
        pickAnchor: null,
        pickCursor: null,
        source,
      });
      setAcDismissed(null);
      setAcIndex(0);
      return;
    }
    setEdit({ ...cur, draft: value, caret, picked: 0, pickAnchor: null, pickCursor: null, source });
    setAcIndex(0);
  };
  // ---- docked editor (phone) --------------------------------------------------
  /** On a phone the formula bar docks above the keyboard while editing. */
  const docked = compact && !!edit && edit.source === "bar";
  const DOCK_ROW = 48;
  const DOCK_KEYS = 48;
  const DOCK_SIG = 26;
  const dockH = docked ? DOCK_ROW + DOCK_KEYS + (sigHelp ? DOCK_SIG : 0) : 0;
  /** Client y of the docked bar's top edge (just above the keyboard). */
  const dockTop = vv.top + vv.height - dockH;
  /** The symbol strip above a phone keyboard: `=`, `(`, `:` … are a layer deep there. */
  const insertSymbol = (text: string) => {
    const cur = editRef.current;
    if (!cur) return;
    const next = insertAt(cur.draft, cur.caret, 0, text);
    caretSync.current = true;
    setEdit({
      ...cur,
      draft: next.draft,
      caret: next.caret,
      picked: 0,
      pickAnchor: null,
      pickCursor: null,
    });
  };
  return {
    dockH,
    dockTop,
    docked,
    goTo: g.goTo,
    insertSymbol,
    onCellInput: g.onCellInput,
    onCellKeyDown: g.onCellKeyDown,
    onInputChange,
    onInputKeyDown: g.onInputKeyDown,
  };
}

export function useGridKeyboard(g: GridCore & GridEditing & GridEdits & GridMenu) {
  const p1 = useGridKeyboardPart1(g);
  const p2 = useGridKeyboardPart2({ ...g, ...p1 });
  const p3 = useGridKeyboardPart3({ ...g, ...p1, ...p2 });
  return useGridKeyboardTail({ ...g, ...p1, ...p2, ...p3 });
}

export type GridKeyboard = ReturnType<typeof useGridKeyboard>;
