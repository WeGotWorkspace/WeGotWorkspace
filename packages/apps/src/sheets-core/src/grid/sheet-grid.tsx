import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { cn } from "@/lib/utils";
import { cellName, columnLetter, columnRef } from "@/sheets-core/src/model/cell-refs";
import type { CellRange, Sheet } from "@/sheets-core/src/model/workbook-types";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { gridKeyAction, type GridKeyAction } from "./grid-keymap";
import {
  gridMetrics,
  scrollToReveal,
  SHEET_ROW_HEADER_WIDTH,
  SHEET_ROW_HEIGHT,
} from "./sheet-grid-metrics";
import { SheetGridRow, type GridCellEditor } from "./sheet-grid-row";
import type { CellEditorApi } from "./use-cell-editor";
import type { SheetSelectionApi } from "./use-sheet-selection";
import { useGridWindow } from "./use-grid-window";
import "./sheet-grid.css";

export type SheetGridProps = {
  sheet: Sheet;
  selection: SheetSelectionApi;
  editor: CellEditorApi;
  onClearRange: (range: CellRange) => void;
  onToggleStyle: (mark: "bold" | "italic") => void;
  /** Bump to move focus to the active cell (after the formula bar commits, say). */
  focusRequest?: number;
  labels?: SheetsLabels;
  locale?: string;
};

/** Header text with a header row; the ref (letter unless overridden) without one. */
function columnLabel(sheet: Sheet, col: number): string {
  return sheet.header ? sheet.columns[col]?.name || columnLetter(col) : columnRef(sheet, col);
}

function cellFromTarget(target: EventTarget | null): { row: number; col: number } | null {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-cell]") : null;
  if (!el?.dataset.cell) return null;
  const [row, col] = el.dataset.cell.split(":").map(Number) as [number, number];
  return { row, col };
}

/**
 * The windowed sheet grid: a sticky header row (the CSV header, or letters without one),
 * frozen rows under it, then the body. One `role="grid"`, roving focus on the active
 * gridcell, the editor input only while editing. Reads a {@link Sheet}, writes through
 * the selection and editor APIs it is handed.
 */
export function SheetGrid({
  sheet,
  selection,
  editor,
  onClearRange,
  onToggleStyle,
  focusRequest = 0,
  labels = sheetsLabels,
  locale,
}: SheetGridProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const ownsFocus = useRef(false);
  const dragging = useRef(false);
  const [focusTick, setFocusTick] = useState(0);
  const metrics = useMemo(() => gridMetrics(sheet), [sheet]);
  const gridWindow = useGridWindow(scrollerRef, metrics);
  const { active } = selection.selection;
  const range = selection.range;
  const rowCount = sheet.rows.length;
  const colCount = sheet.columns.length;

  const requestFocus = useCallback(() => {
    ownsFocus.current = true;
    setFocusTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    if (focusRequest > 0) requestFocus();
  }, [focusRequest, requestFocus]);

  // Keep the active cell in view and focused while the grid owns focus.
  useEffect(() => {
    if (!ownsFocus.current || editor.editing) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const reveal = scrollToReveal(metrics, active.row, active.col, {
      scrollTop: scroller.scrollTop,
      scrollLeft: scroller.scrollLeft,
      width: scroller.clientWidth,
      height: scroller.clientHeight,
    });
    if (reveal) scroller.scrollTo(reveal.left, reveal.top);
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-cell="${active.row}:${active.col}"]`)
      ?.focus({ preventScroll: true });
  }, [active.col, active.row, editor.editing, focusTick, metrics]);

  const startEdit = useCallback(
    (initial?: string) => {
      const raw = sheet.rows[active.row - 1]?.[active.col] ?? "";
      editor.start(active, raw, "cell", initial);
    },
    [active, editor, sheet.rows],
  );

  const runAction = useCallback(
    (action: GridKeyAction) => {
      const page = Math.max(1, Math.floor(gridWindow.viewport.height / SHEET_ROW_HEIGHT) - 2);
      const from =
        action.kind !== "edit" && "extend" in action && action.extend
          ? selection.selection.focus
          : active;
      switch (action.kind) {
        case "move":
          selection.move(action.rows, action.cols, action.extend);
          break;
        case "page":
          selection.move(action.direction * page, 0, action.extend);
          break;
        case "jump": {
          const to =
            action.to === "row-start"
              ? { row: from.row, col: 0 }
              : action.to === "row-end"
                ? { row: from.row, col: colCount - 1 }
                : action.to === "sheet-start"
                  ? { row: 1, col: from.col }
                  : { row: rowCount, col: from.col };
          selection.select(to, action.extend);
          break;
        }
        case "edit":
          startEdit(action.initial);
          return;
        case "clear":
          onClearRange(range);
          break;
        case "style":
          onToggleStyle(action.mark);
          break;
        case "select-all":
          selection.select({ row: 1, col: 0 });
          selection.select({ row: rowCount, col: colCount - 1 }, true);
          break;
        case "select-column":
          selection.selectColumns(range.start.col, range.end.col);
          break;
        case "select-row":
          selection.selectRows(range.start.row, range.end.row);
          break;
      }
      requestFocus();
    },
    [
      active,
      colCount,
      onClearRange,
      onToggleStyle,
      range,
      requestFocus,
      rowCount,
      selection,
      startEdit,
      gridWindow.viewport.height,
    ],
  );

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editor.editing || event.target instanceof HTMLInputElement) return;
    const action = gridKeyAction(event);
    if (!action) return;
    event.preventDefault();
    runAction(action);
  };

  const onEditorKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        editor.commit();
        if (event.key === "Enter") selection.move(event.shiftKey ? -1 : 1, 0);
        else selection.move(0, event.shiftKey ? -1 : 1);
        requestFocus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        editor.cancel();
        requestFocus();
      }
    },
    [editor, requestFocus, selection],
  );

  const cellEditor: GridCellEditor | null =
    editor.editing && editor.editing.surface === "cell"
      ? {
          col: editor.editing.position.col,
          draft: editor.editing.draft,
          label: labels.cellEditor(cellName(sheet, editor.editing.position)),
          onDraftChange: editor.setDraft,
          onKeyDown: onEditorKeyDown,
          onBlur: () => void editor.commit(),
        }
      : null;
  const editingRow = cellEditor ? editor.editing!.position.row : null;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    const columnHeader = target.closest<HTMLElement>("[data-col-header]");
    const rowHeader = target.closest<HTMLElement>("[data-row-header]");
    if (columnHeader) {
      const col = Number(columnHeader.dataset.colHeader);
      selection.selectColumns(event.shiftKey ? range.start.col : col, col);
    } else if (rowHeader) {
      const row = Number(rowHeader.dataset.rowHeader);
      selection.selectRows(event.shiftKey ? range.start.row : row, row);
    } else if (target.closest("[data-corner]")) {
      runAction({ kind: "select-all" });
      return;
    } else {
      const cell = cellFromTarget(target);
      if (!cell || target instanceof HTMLInputElement) return;
      if (editor.editing) editor.commit();
      selection.select(cell, event.shiftKey);
      dragging.current = true;
    }
    event.preventDefault();
    requestFocus();
  };

  const onPointerOver = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current || event.buttons !== 1) return;
    const cell = cellFromTarget(event.target);
    if (cell) selection.select(cell, true);
  };

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    document.addEventListener("pointerup", stop);
    return () => document.removeEventListener("pointerup", stop);
  }, []);

  const rowProps = (row: number, top?: number) => {
    const inRange = row >= range.start.row && row <= range.end.row;
    const colPinned =
      active.col < gridWindow.cols.start || active.col >= gridWindow.cols.end ? active.col : null;
    return {
      sheet,
      row,
      top,
      colStart: gridWindow.cols.start,
      colEnd: gridWindow.cols.end,
      pinnedCol: row === active.row ? colPinned : null,
      colOffsets: metrics.colOffsets,
      width: metrics.totalWidth,
      activeCol: row === active.row ? active.col : null,
      rangeFrom: inRange ? range.start.col : null,
      rangeTo: inRange ? range.end.col : null,
      rowSelected: inRange && range.start.col === 0 && range.end.col === colCount - 1,
      editor: row === editingRow ? cellEditor : null,
      locale,
    };
  };

  const frozen = Array.from({ length: metrics.frozenDataRows }, (_, index) => index + 1);
  const bodyRows: number[] = [];
  const firstBody = metrics.frozenDataRows + 1;
  const activeBodyIndex = active.row - firstBody;
  if (activeBodyIndex >= 0 && activeBodyIndex < gridWindow.rows.start) bodyRows.push(active.row);
  for (let index = gridWindow.rows.start; index < gridWindow.rows.end; index += 1)
    bodyRows.push(index + firstBody);
  if (activeBodyIndex >= gridWindow.rows.end) bodyRows.push(active.row);

  const headerCols: number[] = [];
  for (let col = gridWindow.cols.start; col < gridWindow.cols.end; col += 1) headerCols.push(col);

  return (
    <div
      ref={rootRef}
      role="grid"
      aria-label={labels.grid(sheet.name)}
      aria-rowcount={rowCount + 1}
      aria-colcount={colCount + 1}
      aria-multiselectable
      className="sheet-grid"
      onKeyDown={onGridKeyDown}
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null))
          ownsFocus.current = false;
      }}
    >
      <div
        ref={scrollerRef}
        className="sheet-grid__scroller"
        onPointerDown={onPointerDown}
        onPointerOver={onPointerOver}
        onDoubleClick={(event) => {
          if (cellFromTarget(event.target) && !editor.editing) startEdit();
        }}
      >
        <div
          className="sheet-grid__canvas"
          style={{ width: metrics.totalWidth, height: metrics.totalHeight }}
        >
          <div className="sheet-grid__sticky" style={{ width: metrics.totalWidth }}>
            <div
              role="row"
              aria-rowindex={1}
              className="sheet-grid__header-row"
              style={{ width: metrics.totalWidth }}
            >
              <div role="columnheader" aria-colindex={1} data-corner className="sheet-grid__corner">
                <span className="sr-only">{labels.rowHeaderCorner}</span>
              </div>
              {headerCols.map((col) => {
                const selected = col >= range.start.col && col <= range.end.col;
                return (
                  <div
                    key={col}
                    role="columnheader"
                    aria-colindex={col + 2}
                    data-col-header={col}
                    className={cn(
                      "sheet-grid__col-header",
                      selected && "sheet-grid__col-header--active",
                      selected && selection.wholeColumns && "sheet-grid__col-header--selected",
                    )}
                    style={{
                      left: SHEET_ROW_HEADER_WIDTH + metrics.colOffsets[col]!,
                      width: metrics.colOffsets[col + 1]! - metrics.colOffsets[col]!,
                    }}
                  >
                    <span className="sheet-grid__col-header-text">{columnLabel(sheet, col)}</span>
                  </div>
                );
              })}
            </div>
            {frozen.map((row) => (
              <SheetGridRow key={row} {...rowProps(row)} />
            ))}
          </div>
          <div
            className="sheet-grid__body"
            style={{
              width: metrics.totalWidth,
              height: metrics.totalHeight - metrics.stickyHeight,
            }}
          >
            {bodyRows.map((row) => (
              <SheetGridRow
                key={row}
                {...rowProps(row, metrics.bodyRowOffsets[row - firstBody]!)}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
