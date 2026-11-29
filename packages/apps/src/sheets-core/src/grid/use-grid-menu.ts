// Row and column operations and the context menu for the SheetGrid.
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { type MenuItem } from "./context-menu";
import {
  deleteColumns,
  deleteRows,
  insertColumns,
  insertRows,
  LOCAL,
  moveColumns,
  moveRows,
  setColumnWidth,
  setFrozenRows,
  sortRows,
} from "./grid-ops";
import { lastRange, selectCols, selectRows, single } from "./selection";
import { readSnap } from "./snapshot";
import { MOD, isMac, showValue, textWidth } from "./grid-shared";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";

export function useGridMenu(g: GridCore & GridEditing & GridEdits) {
  const {
    act,
    applyFill,
    blockedWrite,
    book,
    bounds,
    clearRanges,
    clipRef,
    coarse,
    colCount,
    columns,
    copyFromMenu,
    doc,
    fillCopy,
    fillDownToNeighbour,
    frozen,
    headerName,
    lastPointer,
    pasteFromMenu,
    rawAt,
    readOnly,
    rowCount,
    rows,
    say,
    scrollerRef,
    sel,
    selRef,
    select,
    setFillFor,
    setMenu,
    setSel,
    setWidthDialog,
    sheet,
    sheetId,
    touchVariant,
    valueAt,
  } = g;
  // ---- row / column ops ------------------------------------------------------
  const autoFit = useCallback(
    (cs: number[]) => {
      if (blockedWrite()) return;
      doc.transact(() => {
        for (const c of cs) {
          const col = columns[c];
          if (!col) continue;
          let w =
            textWidth(col.name ?? col.ref, "500 14px system-ui") +
            textWidth(col.name && col.name !== col.ref ? col.ref : "", "11px system-ui") +
            32;
          for (let r = 0; r < rows.length; r += 1) {
            const v = valueAt(r, c);
            if (v === undefined || v === "") continue;
            w = Math.max(w, textWidth(showValue(v, col)) + 18);
          }
          setColumnWidth(sheet, col.colId, Math.max(48, Math.min(600, Math.ceil(w))));
        }
      }, LOCAL);
    },
    [doc, columns, rows, valueAt],
  );

  const insertRowsAt = (at: number, count: number) => {
    if (blockedWrite()) return;
    insertRows(sheet, at, count);
    select(selectRows(at, at + count - 1, { rows: rowCount + count, cols: colCount }), null);
    say(`Inserted ${count === 1 ? "1 row" : `${count} rows`} at row ${at + 1}`);
  };
  /** After Add row: once the new row is drawn, scroll to the end so the button stays in view. */
  const revealEnd = useRef(false);
  useLayoutEffect(() => {
    if (!revealEnd.current) return;
    revealEnd.current = false;
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rowCount, scrollerRef]);
  /** The add buttons sit inside the scroller: keep their press away from cell selection. */
  const stopGrid = (e: ReactPointerEvent) => e.stopPropagation();
  const insertColsAt = (at: number, count: number) => {
    if (blockedWrite()) return;
    insertColumns(sheet, at, count);
    select(selectCols(at, at + count - 1, { rows: rowCount, cols: colCount + count }), null);
    say(`Inserted ${count === 1 ? "1 column" : `${count} columns`}`);
  };
  /** Keyboard route for what header drag does with the mouse. */
  const moveSelected = (axis: "row" | "col", delta: -1 | 1) => {
    if (blockedWrite()) return;
    const range = lastRange(selRef.current);
    const from = axis === "row" ? range.r1 : range.c1;
    const count = axis === "row" ? range.r2 - range.r1 + 1 : range.c2 - range.c1 + 1;
    const max = axis === "row" ? rowCount : colCount;
    const start = from + delta;
    if (start < 0 || start + count > max) {
      say(`Cannot move ${axis === "row" ? "rows" : "columns"} further`);
      return;
    }
    const to = delta < 0 ? from - 1 : from + count + 1;
    if (axis === "row") {
      moveRows(sheet, from, count, to);
      // Integration: spike 8's keyboard route and spike 7's menu route were two copies; one now.
      select(selectRows(start, start + count - 1, bounds, selRef.current.active.c), {
        r: start,
        c: selRef.current.active.c,
      });
      say(`Moved to row ${start + 1}`);
    } else {
      moveColumns(sheet, from, count, to);
      select(selectCols(start, start + count - 1, bounds, selRef.current.active.r), {
        r: selRef.current.active.r,
        c: start,
      });
      say(`Moved to column ${start + 1}`);
    }
  };
  /** Keyboard route for fill-handle drags: extend the series at the top of the range into the rest. */
  const fillSeriesDown = () => {
    if (blockedWrite()) return;
    const range = lastRange(selRef.current);
    let end = range.r1;
    while (end + 1 < range.r2 && rawAt(end + 1, range.c1) !== "") end += 1;
    if (end >= range.r2) {
      say("Select the series and the empty cells to fill");
      return;
    }
    applyFill({ ...range, r2: end }, range, false);
  };
  const deleteSelectedRows = () => {
    if (blockedWrite()) return;
    const idx = new Set<number>();
    for (const range of selRef.current.ranges)
      for (let r = range.r1; r <= range.r2; r += 1) idx.add(r);
    deleteRows(sheet, [...idx]);
    setSel(single({ r: Math.min(...idx), c: selRef.current.active.c }));
    act(`Deleted ${idx.size === 1 ? "1 row" : `${idx.size} rows`}`);
  };
  const deleteSelectedCols = () => {
    if (blockedWrite()) return;
    const idx = new Set<number>();
    for (const range of selRef.current.ranges)
      for (let c = range.c1; c <= range.c2; c += 1) idx.add(c);
    deleteColumns(sheet, [...idx]);
    setSel(single({ r: selRef.current.active.r, c: Math.min(...idx) }));
    act(`Deleted ${idx.size === 1 ? "1 column" : `${idx.size} columns`}`);
  };

  // ---- menu ------------------------------------------------------------------
  /**
   * Sort the sheet's rows by one column, on the values people see (a formula by its result).
   * Frozen rows stay on top. The order is the file's: everyone sees it, Undo takes it back.
   */
  const sortBy = (c: number, descending: boolean) => {
    if (blockedWrite()) return;
    const col = columns[c];
    if (!col) return;
    const snap = readSnap(book, sheetId);
    const byRow = new Map(snap.rowIds.map((rowId, r) => [rowId, valueAt(r, c)]));
    const changed = sortRows(sheet, col.colId, descending, {
      keep: frozen,
      valueFor: (rowId) => byRow.get(rowId),
    });
    const how = `${headerName(c)}, ${descending ? "Z to A" : "A to Z"}`;
    if (changed) act(`Sorted by ${how}`);
    else say(`Already sorted by ${how}`);
  };

  const openMenuAt = (x: number, y: number, kind: "cell" | "row" | "col") =>
    // Under a finger, open below the contact point so the lifting finger does not land on an item.
    setMenu({ x, y: lastPointer.current === "touch" ? y + 28 : y, kind });

  const menuItems = (kind: "cell" | "row" | "col"): MenuItem[] => {
    if (readOnly)
      return [
        {
          id: "copy",
          label: "Copy",
          shortcut: `${MOD}C`,
          onSelect: () => void copyFromMenu(false),
        },
      ];
    const range = lastRange(sel);
    const rowsN = range.r2 - range.r1 + 1;
    const colsN = range.c2 - range.c1 + 1;
    const plural = (n: number, one: string, many: string) =>
      n === 1 ? `1 ${one}` : `${n} ${many}`;
    const clip = clipRef.current;
    const items: MenuItem[] = [
      { id: "cut", label: "Cut", shortcut: `${MOD}X`, onSelect: () => void copyFromMenu(true) },
      { id: "copy", label: "Copy", shortcut: `${MOD}C`, onSelect: () => void copyFromMenu(false) },
      {
        id: "paste",
        label: "Paste",
        shortcut: `${MOD}V`,
        onSelect: () => void pasteFromMenu(false),
      },
      {
        id: "paste-values",
        label: "Paste values only",
        shortcut: `${isMac ? "⇧⌘" : "Ctrl+Shift+"}V`,
        onSelect: () => void pasteFromMenu(true),
      },
      "sep",
    ];
    if (coarse && kind === "cell") {
      // No ⌘D / ⌘R on a phone keyboard; variant B also has no always-on fill handle.
      if (touchVariant === "b")
        items.push({
          id: "fill-drag",
          label: "Fill…",
          onSelect: () => setFillFor(lastRange(selRef.current)),
        });
      items.push(
        {
          id: "fill-down",
          label: "Fill down",
          disabled: range.r1 === range.r2 && range.r1 === 0,
          onSelect: () => fillCopy("down"),
        },
        {
          id: "fill-right",
          label: "Fill right",
          disabled: range.c1 === range.c2 && range.c1 === 0,
          onSelect: () => fillCopy("right"),
        },
        "sep",
      );
    }
    if (coarse && kind === "row") {
      items.push(
        {
          id: "move-rows-up",
          label: rowsN === 1 ? "Move row up" : "Move rows up",
          disabled: range.r1 === 0,
          onSelect: () => moveSelected("row", -1),
        },
        {
          id: "move-rows-down",
          label: rowsN === 1 ? "Move row down" : "Move rows down",
          disabled: range.r2 >= rowCount - 1,
          onSelect: () => moveSelected("row", 1),
        },
      );
    }
    if (coarse && kind === "col") {
      items.push(
        {
          id: "move-cols-left",
          label: colsN === 1 ? "Move column left" : "Move columns left",
          disabled: range.c1 === 0,
          onSelect: () => moveSelected("col", -1),
        },
        {
          id: "move-cols-right",
          label: colsN === 1 ? "Move column right" : "Move columns right",
          disabled: range.c2 >= colCount - 1,
          onSelect: () => moveSelected("col", 1),
        },
      );
    }
    if (kind !== "col") {
      items.push(
        {
          id: "insert-rows-above",
          label: `Insert ${plural(rowsN, "row", "rows")} above`,
          // ⌥⌘= / ⌥⌘− act on rows unless whole columns are selected (onKeyDown).
          shortcut: `${isMac ? "⌥⌘" : "Ctrl+Alt+"}=`,
          onSelect: () => insertRowsAt(range.r1, rowsN),
        },
        {
          id: "insert-rows-below",
          label: `Insert ${plural(rowsN, "row", "rows")} below`,
          onSelect: () => insertRowsAt(range.r2 + 1, rowsN),
        },
      );
      if (clip?.wholeRows)
        items.push({
          id: "insert-copied-rows",
          label: "Insert copied rows above",
          onSelect: () => void pasteFromMenu(false, "rows"),
        });
      items.push({
        id: "delete-rows",
        label: `Delete ${plural(rowsN, "row", "rows")}`,
        shortcut: `${isMac ? "⌥⌘" : "Ctrl+Alt+"}−`,
        onSelect: deleteSelectedRows,
      });
    }
    if (kind !== "row") {
      items.push(
        {
          id: "insert-cols-left",
          label: `Insert ${plural(colsN, "column", "columns")} left`,
          shortcut: kind === "col" ? `${isMac ? "⌥⌘" : "Ctrl+Alt+"}=` : undefined,
          onSelect: () => insertColsAt(range.c1, colsN),
        },
        {
          id: "insert-cols-right",
          label: `Insert ${plural(colsN, "column", "columns")} right`,
          onSelect: () => insertColsAt(range.c2 + 1, colsN),
        },
      );
      if (clip?.wholeCols)
        items.push({
          id: "insert-copied-cols",
          label: "Insert copied columns left",
          onSelect: () => void pasteFromMenu(false, "cols"),
        });
      items.push({
        id: "delete-cols",
        label: `Delete ${plural(colsN, "column", "columns")}`,
        shortcut: kind === "col" ? `${isMac ? "⌥⌘" : "Ctrl+Alt+"}−` : undefined,
        onSelect: deleteSelectedCols,
      });
    }
    items.push("sep", {
      id: "clear",
      label: "Clear contents",
      shortcut: "Delete",
      onSelect: () => clearRanges(sel.ranges),
    });
    // Spike 8: keyboard routes for what is otherwise mouse-only (fill handle, header drag, resize).
    if (kind === "cell") {
      items.push(
        {
          id: "fill-down",
          label: "Fill down",
          shortcut: `${MOD}D`,
          onSelect: () => fillCopy("down"),
        },
        {
          id: "fill-right",
          label: "Fill right",
          shortcut: `${MOD}R`,
          onSelect: () => fillCopy("right"),
        },
        {
          id: "fill-series",
          label: "Fill series down",
          disabled: rowsN < 2,
          onSelect: fillSeriesDown,
        },
        { id: "fill-to-data", label: "Fill down to end of data", onSelect: fillDownToNeighbour },
      );
    }
    // Integration: spike 7 already put the move items at the top of a header menu on touch.
    if (kind !== "col" && !(coarse && kind === "row")) {
      items.push(
        {
          id: "move-rows-up",
          label: rowsN === 1 ? "Move row up" : "Move rows up",
          shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}↑`,
          disabled: range.r1 === 0,
          onSelect: () => moveSelected("row", -1),
        },
        {
          id: "move-rows-down",
          label: rowsN === 1 ? "Move row down" : "Move rows down",
          shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}↓`,
          disabled: range.r2 >= rowCount - 1,
          onSelect: () => moveSelected("row", 1),
        },
      );
    }
    if (kind !== "row") {
      if (!(coarse && kind === "col"))
        items.push(
          {
            id: "move-cols-left",
            label: colsN === 1 ? "Move column left" : "Move columns left",
            shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}←`,
            disabled: range.c1 === 0,
            onSelect: () => moveSelected("col", -1),
          },
          {
            id: "move-cols-right",
            label: colsN === 1 ? "Move column right" : "Move columns right",
            shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}→`,
            disabled: range.c2 >= colCount - 1,
            onSelect: () => moveSelected("col", 1),
          },
        );
      items.push({
        id: "col-width",
        label: "Column width…",
        onSelect: () =>
          setWidthDialog({ cols: Array.from({ length: colsN }, (_, i) => range.c1 + i) }),
      });
    }
    if (kind !== "row" && colsN === 1)
      items.push(
        "sep",
        {
          id: "sort-asc",
          label: "Sort sheet A → Z",
          disabled: rowCount - frozen < 2,
          onSelect: () => sortBy(range.c1, false),
        },
        {
          id: "sort-desc",
          label: "Sort sheet Z → A",
          disabled: rowCount - frozen < 2,
          onSelect: () => sortBy(range.c1, true),
        },
        "sep",
      );
    if (kind === "col")
      items.push({
        id: "autofit",
        label: "Fit column width to content",
        onSelect: () => autoFit(Array.from({ length: colsN }, (_, i) => range.c1 + i)),
      });
    if (kind !== "col") {
      items.push(
        frozen === range.r2 + 1
          ? { id: "unfreeze", label: "Unfreeze rows", onSelect: () => setFrozenRows(sheet, 0) }
          : {
              id: "freeze",
              label: `Freeze up to row ${range.r2 + 1}`,
              onSelect: () => setFrozenRows(sheet, range.r2 + 1),
            },
      );
    }
    return items;
  };

  return {
    autoFit,
    deleteSelectedCols,
    deleteSelectedRows,
    insertColsAt,
    insertRowsAt,
    menuItems,
    moveSelected,
    openMenuAt,
    revealEnd,
    stopGrid,
  };
}

export type GridMenu = ReturnType<typeof useGridMenu>;
