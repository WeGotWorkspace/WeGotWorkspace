// Row and column operations and the context menu for the SheetGrid.
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  deleteColumns,
  deleteRows,
  insertColumns,
  insertRows,
  LOCAL,
  moveColumns,
  moveRows,
  setColumnWidth,
  sortRows,
  trailingSummaryRows,
} from "./grid-ops";
import { mergedRowIds } from "../model/merges";
import { lastRange, selectCols, selectRows, single } from "./selection";
import { readSnap } from "./snapshot";
import { showValue, textWidth } from "./grid-shared";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import { gridMenuItems } from "./grid-menu-items";

export function useGridMenuPart1(g: GridCore & GridEditing & GridEdits) {
  const {
    act,
    applyFill,
    blockedWrite,
    bounds,
    colCount,
    columns,
    doc,
    filteredRef,
    rawAt,
    rowCount,
    rows,
    say,
    scrollerRef,
    selRef,
    select,
    setSel,
    sheet,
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
      for (let r = range.r1; r <= range.r2; r += 1) if (!filteredRef.current.has(r)) idx.add(r);
    if (idx.size === 0) return;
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
  return {
    autoFit,
    deleteSelectedCols,
    deleteSelectedRows,
    fillSeriesDown,
    insertColsAt,
    insertRowsAt,
    moveSelected,
    revealEnd,
    stopGrid,
  };
}

export type GridMenuPart1 = ReturnType<typeof useGridMenuPart1>;

export function useGridMenuPart2(g: GridCore & GridEditing & GridEdits & GridMenuPart1) {
  const {
    act,
    blockedWrite,
    book,
    columns,
    frozen,
    headerName,
    lastPointer,
    say,
    setMenu,
    sheet,
    sheetId,
    valueAt,
  } = g;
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
    // Rows inside a merge do not move; say so (merges.ts).
    const merged = mergedRowIds(sheet);
    const tail = trailingSummaryRows(sheet, frozen);
    const stayed = snap.rowIds.slice(frozen, snap.rowIds.length - tail).some((id) => merged.has(id))
      ? ". Rows with merged cells stayed in place"
      : "";
    if (changed) act(`Sorted by ${how}${stayed}`);
    else say(`Already sorted by ${how}`);
  };
  /** `col`: the column under the pointer (Column settings…); unset, the active cell's. */
  const openMenuAt = (x: number, y: number, kind: "cell" | "row" | "col", col?: number) =>
    // Under a finger, open below the contact point so the lifting finger does not land on an item.
    setMenu({ x, y: lastPointer.current === "touch" ? y + 28 : y, kind, col });
  return { openMenuAt, sortBy };
}

export type GridMenuPart2 = ReturnType<typeof useGridMenuPart2>;

export function useGridMenuPart3(
  g: GridCore & GridEditing & GridEdits & GridMenuPart1 & GridMenuPart2,
) {
  const menuItems = (kind: "cell" | "row" | "col", col?: number) => gridMenuItems(g, kind, col);
  return { menuItems };
}

type GridMenuPart3 = ReturnType<typeof useGridMenuPart3>;

export function useGridMenuTail(
  g: GridCore & GridEditing & GridEdits & GridMenuPart1 & GridMenuPart2 & GridMenuPart3,
) {
  return {
    autoFit: g.autoFit,
    deleteSelectedCols: g.deleteSelectedCols,
    deleteSelectedRows: g.deleteSelectedRows,
    insertColsAt: g.insertColsAt,
    insertRowsAt: g.insertRowsAt,
    menuItems: g.menuItems,
    moveSelected: g.moveSelected,
    openMenuAt: g.openMenuAt,
    revealEnd: g.revealEnd,
    stopGrid: g.stopGrid,
  };
}

export function useGridMenu(g: GridCore & GridEditing & GridEdits) {
  const p1 = useGridMenuPart1(g);
  const p2 = useGridMenuPart2({ ...g, ...p1 });
  const p3 = useGridMenuPart3({ ...g, ...p1, ...p2 });
  return useGridMenuTail({ ...g, ...p1, ...p2, ...p3 });
}

export type GridMenu = ReturnType<typeof useGridMenu>;
