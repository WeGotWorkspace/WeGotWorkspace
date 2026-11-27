import { columnLetter, normalizeRange } from "./cell-refs";
import type { ColumnPatch, SheetPatch, SheetsWorkbookSource } from "./workbook-source";
import {
  cellKey,
  type CellRange,
  type CellStyle,
  type Sheet,
  type SheetColumn,
  type Workbook,
} from "./workbook-types";

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}${idCounter.toString(36)}`;
}

export function emptyColumn(name: string): SheetColumn {
  return { id: nextId("c"), name, type: "string", format: {}, style: {}, validate: {} };
}

export function emptySheet(index: number, columnCount = 6, rowCount = 50): Sheet {
  const ref = `sheet${index}`;
  return {
    id: nextId("s"),
    ref,
    name: `Sheet ${index}`,
    header: false,
    frozenRows: 0,
    columns: Array.from({ length: columnCount }, (_, col) => emptyColumn(columnLetter(col))),
    rows: Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => "")),
    cellStyles: {},
  };
}

function uniqueSheetRef(workbook: Workbook): number {
  const taken = new Set(workbook.sheets.map((sheet) => sheet.ref.toLowerCase()));
  let index = workbook.sheets.length + 1;
  while (taken.has(`sheet${index}`)) index += 1;
  return index;
}

/**
 * Toggling `header` moves a row, it does not lose one: the header row is part of the
 * CSV body (spec §4.1). On: the first data row becomes the column names. Off: the names
 * become the first data row and the columns fall back to letters.
 */
function applyHeaderToggle(sheet: Sheet, header: boolean): Sheet {
  if (header === sheet.header) return sheet;
  if (header) {
    const [first = [], ...rest] = sheet.rows;
    return {
      ...sheet,
      header,
      frozenRows: Math.max(sheet.frozenRows, 1),
      columns: sheet.columns.map((column, col) => ({
        ...column,
        name: first[col] || columnLetter(col),
      })),
      rows: rest,
      cellStyles: shiftStyleRows(sheet.cellStyles, -1),
    };
  }
  return {
    ...sheet,
    header,
    columns: sheet.columns.map((column, col) => ({ ...column, name: columnLetter(col) })),
    rows: [sheet.columns.map((column) => column.name), ...sheet.rows],
    cellStyles: shiftStyleRows(sheet.cellStyles, 1),
  };
}

function shiftStyleRows(
  styles: Record<string, CellStyle>,
  by: number,
  from = 1,
): Record<string, CellStyle> {
  const out: Record<string, CellStyle> = {};
  for (const [key, style] of Object.entries(styles)) {
    const [rowText, colId] = key.split(":") as [string, string];
    const row = Number(rowText);
    const next = row >= from ? row + by : row;
    if (next >= 1) out[cellKey(next, colId)] = style;
  }
  return out;
}

function mergeStyle(base: CellStyle | undefined, patch: CellStyle): CellStyle | undefined {
  const next: CellStyle = { ...base, ...patch };
  for (const key of Object.keys(next) as (keyof CellStyle)[]) {
    if (next[key] === undefined) delete next[key];
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** An in-memory {@link SheetsWorkbookSource}: the mock tier for Storybook and the dev app. */
export function createMemoryWorkbookSource(initial: Workbook): SheetsWorkbookSource {
  let workbook = initial;
  const listeners = new Set<() => void>();

  const commit = (next: Workbook) => {
    workbook = next;
    for (const listener of listeners) listener();
  };
  const updateSheetById = (sheetId: string, update: (sheet: Sheet) => Sheet) => {
    commit({
      ...workbook,
      sheets: workbook.sheets.map((sheet) => (sheet.id === sheetId ? update(sheet) : sheet)),
    });
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => workbook,

    updateMeta(patch) {
      commit({ ...workbook, meta: { ...workbook.meta, ...patch } });
    },

    addSheet() {
      const sheet = emptySheet(uniqueSheetRef(workbook));
      commit({ ...workbook, sheets: [...workbook.sheets, sheet] });
      return sheet.id;
    },
    updateSheet(sheetId, patch: SheetPatch) {
      updateSheetById(sheetId, (sheet) => {
        const { header, ...rest } = patch;
        const toggled = header === undefined ? sheet : applyHeaderToggle(sheet, header);
        return { ...toggled, ...rest };
      });
    },
    moveSheet(sheetId, toIndex) {
      const from = workbook.sheets.findIndex((sheet) => sheet.id === sheetId);
      if (from < 0) return;
      const sheets = [...workbook.sheets];
      const [moved] = sheets.splice(from, 1);
      sheets.splice(Math.max(0, Math.min(sheets.length, toIndex)), 0, moved!);
      commit({ ...workbook, sheets });
    },
    deleteSheet(sheetId) {
      if (workbook.sheets.length <= 1) return;
      commit({ ...workbook, sheets: workbook.sheets.filter((sheet) => sheet.id !== sheetId) });
    },

    updateColumn(sheetId, colId, patch: ColumnPatch) {
      updateSheetById(sheetId, (sheet) => ({
        ...sheet,
        columns: sheet.columns.map((column) =>
          column.id === colId ? { ...column, ...patch } : column,
        ),
      }));
    },
    insertColumns(sheetId, at, count) {
      updateSheetById(sheetId, (sheet) => {
        const added = Array.from({ length: count }, (_, i) =>
          emptyColumn(sheet.header ? `Column ${sheet.columns.length + i + 1}` : ""),
        );
        const columns = [...sheet.columns];
        columns.splice(at, 0, ...added);
        const named = sheet.header
          ? columns
          : columns.map((column, col) => ({ ...column, name: columnLetter(col) }));
        return {
          ...sheet,
          columns: named,
          rows: sheet.rows.map((row) => {
            const next = [...row];
            next.splice(at, 0, ...added.map(() => ""));
            return next;
          }),
        };
      });
    },
    deleteColumns(sheetId, from, count) {
      updateSheetById(sheetId, (sheet) => {
        if (sheet.columns.length - count < 1) return sheet;
        const removed = new Set(sheet.columns.slice(from, from + count).map((column) => column.id));
        const columns = sheet.columns.filter((column) => !removed.has(column.id));
        return {
          ...sheet,
          columns: sheet.header
            ? columns
            : columns.map((column, col) => ({ ...column, name: columnLetter(col) })),
          rows: sheet.rows.map((row) => row.filter((_, col) => col < from || col >= from + count)),
          cellStyles: Object.fromEntries(
            Object.entries(sheet.cellStyles).filter(([key]) => !removed.has(key.split(":")[1]!)),
          ),
        };
      });
    },

    insertRows(sheetId, at, count) {
      updateSheetById(sheetId, (sheet) => {
        const rows = [...sheet.rows];
        rows.splice(at - 1, 0, ...Array.from({ length: count }, () => sheet.columns.map(() => "")));
        return { ...sheet, rows, cellStyles: shiftStyleRows(sheet.cellStyles, count, at) };
      });
    },
    deleteRows(sheetId, from, count) {
      updateSheetById(sheetId, (sheet) => {
        const rows = sheet.rows.filter((_, index) => index + 1 < from || index + 1 >= from + count);
        const styles = Object.fromEntries(
          Object.entries(sheet.cellStyles).filter(([key]) => {
            const row = Number(key.split(":")[0]);
            return row < from || row >= from + count;
          }),
        );
        return { ...sheet, rows, cellStyles: shiftStyleRows(styles, -count, from + count) };
      });
    },

    setCell(sheetId, row, col, raw) {
      updateSheetById(sheetId, (sheet) => {
        if (row < 1 || col < 0 || col >= sheet.columns.length) return sheet;
        const rows = [...sheet.rows];
        while (rows.length < row) rows.push(sheet.columns.map(() => ""));
        const next = [...rows[row - 1]!];
        next[col] = raw;
        rows[row - 1] = next;
        return { ...sheet, rows };
      });
    },
    clearRange(sheetId, range: CellRange) {
      const { start, end } = normalizeRange(range);
      updateSheetById(sheetId, (sheet) => ({
        ...sheet,
        rows: sheet.rows.map((row, index) =>
          index + 1 < start.row || index + 1 > end.row
            ? row
            : row.map((value, col) => (col >= start.col && col <= end.col ? "" : value)),
        ),
      }));
    },
    setCellStyle(sheetId, range, patch) {
      const { start, end } = normalizeRange(range);
      updateSheetById(sheetId, (sheet) => {
        const cellStyles = { ...sheet.cellStyles };
        for (let row = start.row; row <= end.row; row += 1) {
          for (let col = start.col; col <= end.col; col += 1) {
            const column = sheet.columns[col];
            if (!column) continue;
            const key = cellKey(row, column.id);
            const merged = mergeStyle(cellStyles[key], patch);
            if (merged) cellStyles[key] = merged;
            else delete cellStyles[key];
          }
        }
        return { ...sheet, cellStyles };
      });
    },
  };
}
