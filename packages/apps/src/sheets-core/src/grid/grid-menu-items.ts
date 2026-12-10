// The context menu's items for a cell, row or column selection. No hooks: a plain builder.
import { type MenuItem } from "./context-menu";
import {
  firstRowHasFormula,
  firstRowToNames,
  hasColumnNames,
  namesToFirstRow,
  setFrozenRows,
} from "./grid-ops";
import { setColumnsHidden, setRowsHidden } from "../model/ops";
import { cellLink, openLink } from "./links";
import { isWholeCols, isWholeRows, lastRange, type Bounds, type Range } from "./selection";
import { MOD, isMac } from "./grid-shared";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenuPart1, GridMenuPart2 } from "./use-grid-menu";

/** Row or column numbers covered by whole-row or whole-column ranges, sorted, no repeats. */
export function selectedIndices(
  ranges: readonly Range[],
  axis: "row" | "col",
  bounds: Bounds,
  wholeOnly = true,
): number[] {
  const out = new Set<number>();
  for (const r of ranges) {
    if (wholeOnly && !(axis === "row" ? isWholeRows(r, bounds) : isWholeCols(r, bounds))) continue;
    const from = axis === "row" ? r.r1 : r.c1;
    const to = axis === "row" ? r.r2 : r.c2;
    for (let i = from; i <= to; i++) out.add(i);
  }
  return Array.from(out).sort((x, y) => x - y);
}

export type MenuDeps = Pick<
  GridCore & GridEditing & GridEdits & GridMenuPart1 & GridMenuPart2,
  | "act"
  | "autoFit"
  | "clearRanges"
  | "clipRef"
  | "coarse"
  | "colCount"
  | "columnsRef"
  | "copyFromMenu"
  | "deleteSelectedCols"
  | "deleteSelectedRows"
  | "fileFormAt"
  | "fillCopy"
  | "fillDownToNeighbour"
  | "fillSeriesDown"
  | "frozen"
  | "gridOwnsFocus"
  | "hiddenRows"
  | "manualHiddenRows"
  | "insertColsAt"
  | "insertRowsAt"
  | "moveSelected"
  | "onOpenColumnSettings"
  | "pasteFromMenu"
  | "readOnly"
  | "rowCount"
  | "rowsRef"
  | "sel"
  | "selRef"
  | "setFillFor"
  | "setValidationDialog"
  | "setWidthDialog"
  | "sheet"
  | "sortBy"
  | "touchVariant"
  | "wantFocus"
>;

/** `col`: the column under the pointer, for "Column settings…" (default: the active cell's). */
export function gridMenuItems(m: MenuDeps, kind: "cell" | "row" | "col", col?: number): MenuItem[] {
  const {
    act,
    autoFit,
    clearRanges,
    clipRef,
    coarse,
    colCount,
    columnsRef,
    copyFromMenu,
    deleteSelectedCols,
    deleteSelectedRows,
    fillCopy,
    fillDownToNeighbour,
    fillSeriesDown,
    frozen,
    gridOwnsFocus,
    hiddenRows,
    manualHiddenRows,
    insertColsAt,
    insertRowsAt,
    moveSelected,
    onOpenColumnSettings,
    pasteFromMenu,
    readOnly,
    rowCount,
    rowsRef,
    sel,
    selRef,
    setFillFor,
    setValidationDialog,
    setWidthDialog,
    sheet,
    sortBy,
    touchVariant,
    wantFocus,
  } = m;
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
  const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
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
  // #2657: hide the rows or columns of the selection (every selected range, so Cmd/Ctrl+click on
  // several headers hides them all) and show what is hidden next to a header selection. Right
  // under Delete, so it is found without scrolling; a cell selection offers it too.
  if (kind !== "col") {
    const bounds = { rows: rowCount, cols: colCount };
    const picked = selectedIndices(sel.ranges, "row", bounds, kind === "row");
    const toHide = picked.filter((r) => !hiddenRows.has(r));
    const ids = toHide.flatMap((r) => rowsRef.current[r]?.rowId ?? []);
    const next = (r: number) => (r < 0 ? [] : [r]);
    const hiddenIds = Array.from(
      new Set(
        picked
          .flatMap((r) => [...next(r - 1), r, r + 1])
          .filter((r) => manualHiddenRows.has(r))
          .flatMap((r) => rowsRef.current[r]?.rowId ?? []),
      ),
    );
    const n = ids.length;
    // A cell selection offers it once it spans several rows (or whole rows).
    const offer =
      kind === "row" || picked.length > 1 || sel.ranges.some((x) => isWholeRows(x, bounds));
    if (offer)
      items.push({
        id: "hide-rows",
        label: n <= 1 ? "Hide row" : `Hide ${n} rows`,
        disabled: n === 0 || n >= rowCount - hiddenRows.size,
        onSelect: () => {
          setRowsHidden(sheet, ids, true);
          act(n === 1 ? "Row hidden" : `${n} rows hidden`);
        },
      });
    if (kind === "row" && hiddenIds.length > 0)
      items.push({
        id: "show-rows",
        label: "Show hidden rows",
        onSelect: () => {
          setRowsHidden(sheet, hiddenIds, false);
          act(hiddenIds.length === 1 ? "Row shown" : `${hiddenIds.length} rows shown`);
        },
      });
  }
  if (kind !== "row") {
    const cols = columnsRef.current;
    const picked = selectedIndices(
      sel.ranges,
      "col",
      { rows: rowCount, cols: colCount },
      kind === "col",
    );
    const ids = picked.flatMap((c) => (cols[c] && !cols[c].hidden ? [cols[c].colId] : []));
    const hiddenIds = Array.from(
      new Set(
        picked
          .flatMap((c) => [c - 1, c, c + 1])
          .flatMap((c) => (cols[c]?.hidden ? [cols[c].colId] : [])),
      ),
    );
    const visible = cols.filter((col) => !col.hidden).length;
    const n = ids.length;
    const offer =
      kind === "col" ||
      picked.length > 1 ||
      sel.ranges.some((x) => isWholeCols(x, { rows: rowCount, cols: colCount }));
    if (offer)
      items.push({
        id: "hide-cols",
        label: n <= 1 ? "Hide column" : `Hide ${n} columns`,
        disabled: n === 0 || n >= visible,
        onSelect: () => {
          setColumnsHidden(sheet, ids, true);
          act(n === 1 ? "Column hidden" : `${n} columns hidden`);
        },
      });
    if (kind === "col" && hiddenIds.length > 0)
      items.push({
        id: "show-cols",
        label: "Show hidden columns",
        onSelect: () => {
          setColumnsHidden(sheet, hiddenIds, false);
          act(hiddenIds.length === 1 ? "Column shown" : `${hiddenIds.length} columns shown`);
        },
      });
  }
  items.push("sep", {
    id: "clear",
    label: "Clear contents",
    shortcut: "Delete",
    onSelect: () => clearRanges(sel.ranges),
  });
  // Spike 8: keyboard routes for what is otherwise mouse-only (fill handle, header drag, resize).
  const link = kind === "cell" ? cellLink(m.fileFormAt(m.sel.active.r, m.sel.active.c)) : null;
  if (link)
    items.unshift({
      id: "open-link",
      label: "Open link",
      shortcut: `${MOD}↵`,
      onSelect: () => openLink(link.href),
    });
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
    // Product decision: the panel opens from the column's own menu only, not from the ⋮ menu.
    if (onOpenColumnSettings)
      items.push({
        id: "column-settings",
        label: "Column settings…",
        onSelect: () => {
          // Focus goes to the panel. Closing the menu makes the grid claim focus again after
          // this click; let go of it once that has run so it does not pull focus back.
          requestAnimationFrame(() => {
            gridOwnsFocus.current = false;
            wantFocus.current = false;
          });
          onOpenColumnSettings(col ?? sel.active.c);
        },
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
  items.push({
    id: "data-validation",
    label: "Data validation…",
    onSelect: () => setValidationDialog({ ...range }),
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
  // #2491: the column names row and data row 1 trade places (YCSV `header`).
  if (kind === "row" && range.r1 === 0 && range.r2 === 0 && !hasColumnNames(sheet)) {
    // A formula in row 1 would be lost: the item says why it is off (no toast with Undo).
    const formula = firstRowHasFormula(sheet);
    items.push("sep", {
      id: "row-to-names",
      label: formula
        ? "Use row 1 as column names (row 1 has a formula)"
        : "Use row 1 as column names",
      disabled: formula,
      onSelect: () => {
        if (firstRowToNames(sheet)) act("Row 1 is now the column names");
      },
    });
  }
  if (kind === "col" && hasColumnNames(sheet))
    items.push("sep", {
      id: "names-to-row",
      label: "Use column names as row 1",
      onSelect: () => {
        namesToFirstRow(sheet);
        act("Column names are now row 1");
      },
    });
  return items;
}
