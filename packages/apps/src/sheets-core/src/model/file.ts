import YAML from "yaml";
import * as Y from "yjs";
import { detectDialect, serializeCsv, type CsvDialect } from "../ycsv/csv";
import { parseSheet } from "../ycsv/parse";
import { serialize } from "../ycsv/serialize";
import { csvBlocks, splitYcsv } from "../ycsv/split";
import type { ColumnDef, YcsvFile } from "../ycsv/types";
import { CELL_META, cellMetaFromFile, cellMetaToFile, type CellMetaMap } from "./cell-meta";
import { wrapFromFile, wrapToFile, readWrapStyles, writeWrapStyles } from "./cell-wrap-file";
import { columnLetters } from "./column-letters";
import { MAX_ROW_HEIGHT, readRowHeights, type RowHeightMap, writeRowHeights } from "./ops";
import { newColId, newRowId, newSheetId } from "./ids";
import { mergesFromFile, mergesToFile, readMergeIds, writeMergeIds } from "./merges";
import { resolveOrder as resolveIds } from "./order";
import { bookToFileForm, bookToIdForm, type RefScope, type RefSheet } from "./refs";
import { rulesToDoc, rulesToFile, VALIDATE_KEY } from "./range-rules";
import { readColumn } from "./view";
import {
  bookOf,
  HIDDEN_ROW_PREFIX,
  HIDDEN_ROWS,
  LOCAL,
  newSheetMap,
  partsOf,
  sheetIds,
  sheetOrderOf,
  sheetsOf,
} from "./workbook";

/**
 * YCSV text ↔ workbook doc (integration slice). Multi-sheet per spec §3.1/§11: one
 * frontmatter with a `sheets` array, then one `---`-separated CSV body per sheet.
 * A file without `sheets` is one sheet with ref `sheet1`, and a workbook of exactly that
 * one sheet serialises back to the single-sheet form (byte-compatible with the prototype).
 *
 * A file without frontmatter is a plain CSV (§2.4): one sheet, header detected, and its
 * dialect is kept in the book under {@link CSV_DIALECT_KEY} so a save writes CSV again.
 * In a plain CSV a value starting with `=` is text, so it is read as a literal (`'=`).
 */
export const SINGLE_SHEET_REF = "sheet1";

/** Keys that belong to a sheet, not to the workbook, in a single-sheet file. */
const SHEET_KEYS = new Set([
  "header",
  "columns",
  "cells",
  "validate",
  "merges",
  "notes",
  "charts",
  "freeze",
  "row_heights",
  "frozen_rows",
  "hidden_rows",
  "sorted",
]);

/** Book key (editor-only, `_` keys never reach the file) holding a plain CSV's dialect. */
export const CSV_DIALECT_KEY = "_csv";
const PREFERRED_KEYS = [
  "ycsv_version",
  "name",
  "description",
  "created",
  "author",
  "defs",
  "sheets",
];
const SHEET_PREFERRED = [
  "ref",
  "name",
  "header",
  "columns",
  "defs",
  "cells",
  "notes",
  "validate",
  "charts",
];

/**
 * `hidden_rows` (spec §3.8): the file lists data row numbers (1 is the first row below the
 * header, as in §7.1); the doc keeps row ids so the state follows the rows.
 */
export function hiddenRowsToIds(value: unknown, rowIds: readonly string[]): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.flatMap((n) => {
    const id = typeof n === "number" && Number.isInteger(n) ? rowIds[n - 1] : undefined;
    return id === undefined ? [] : [id];
  });
  return ids.length > 0 ? ids : undefined;
}

function hiddenRowsToNumbers(value: unknown, rowIndex: ReadonlyMap<string, number>): number[] {
  if (!Array.isArray(value)) return [];
  const numbers = value.flatMap((id) => {
    const index = typeof id === "string" ? rowIndex.get(id) : undefined;
    return index === undefined ? [] : [index + 1];
  });
  return numbers.sort((a, b) => a - b);
}

export type ParsedSheet = {
  ref: string;
  name?: string;
  file: YcsvFile;
  meta: Record<string, unknown>;
};
export type ParsedBook = { book: Record<string, unknown>; sheets: ParsedSheet[] };

/** §7.5 for a plain CSV: `=` and `'` at the start are text, so they become literals. */
const csvCellToModel = (text: string): string =>
  text.startsWith("=") || text.startsWith("'") ? `'${text}` : text;

/**
 * Columns as the workbook keeps them, so a save writes the header row back as it was read:
 * - a name YAML read as a number (`name: 2024`) is text;
 * - §4.4 H6: a column without a ref takes its letter, unless another column has that ref;
 * - a header cell that differs from the column's ref is kept as its name.
 */
function settleColumns(file: YcsvFile): void {
  const used = new Set(
    file.columns.flatMap((column) => (column.ref ? [column.ref.toLowerCase()] : [])),
  );
  const hasHeader = file.hasHeader !== false && file.header.length > 0;
  file.columns = file.columns.map((given, c) => {
    const column: ColumnDef = { ...given };
    if (typeof column.name === "number" || typeof column.name === "boolean")
      column.name = String(column.name);
    if (!column.ref) {
      const letter = columnLetters(c + 1);
      if (!used.has(letter.toLowerCase())) {
        used.add(letter.toLowerCase());
        column.ref = letter;
      }
    }
    const text = file.header[c] ?? "";
    if (hasHeader && column.name === undefined && text !== (column.ref ?? "")) column.name = text;
    return column;
  });
}

/**
 * `plainCsv`: the file is a `.csv` (spec §2.4), so it has no frontmatter, also when its
 * first line happens to be `---`.
 */
export function parseBook(text: string, { plainCsv = false } = {}): ParsedBook {
  const parsed = parseBookAsWritten(text, plainCsv);
  for (const sheet of parsed.sheets) settleColumns(sheet.file);
  return parsed;
}

function parseBookAsWritten(text: string, plainCsv: boolean): ParsedBook {
  const blocks = plainCsv ? csvBlocks(text) : splitYcsv(text);
  if (!blocks.hasFrontmatter) {
    const dialect = detectDialect(text);
    const file = parseSheet({}, blocks.bodies[0] ?? "", dialect.delimiter);
    file.rows = file.rows.map((row) => row.map(csvCellToModel));
    return {
      book: { [CSV_DIALECT_KEY]: dialect },
      sheets: [{ ref: SINGLE_SHEET_REF, file, meta: { header: file.hasHeader !== false } }],
    };
  }
  const front = (YAML.parse(blocks.yaml) as Record<string, unknown> | null) ?? {};
  if (!Array.isArray(front.sheets)) {
    const sheetFront: Record<string, unknown> = {};
    const book: Record<string, unknown> = {};
    const meta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(front)) {
      if (SHEET_KEYS.has(key)) sheetFront[key] = value;
      else book[key] = value;
      if (SHEET_KEYS.has(key) && key !== "columns") meta[key] = value;
    }
    const file = parseSheet(sheetFront, blocks.bodies[0] ?? "");
    meta.header = file.hasHeader !== false;
    return { book, sheets: [{ ref: SINGLE_SHEET_REF, file, meta }] };
  }
  const book: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(front)) if (key !== "sheets") book[key] = value;
  const sheets = (front.sheets as Record<string, unknown>[]).map((entry, index): ParsedSheet => {
    const ref = typeof entry.ref === "string" && entry.ref !== "" ? entry.ref : `sheet${index + 1}`;
    const file = parseSheet(entry, blocks.bodies[index] ?? "");
    const meta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry))
      if (key !== "ref" && key !== "name" && key !== "columns") meta[key] = value;
    meta.header = file.hasHeader !== false;
    return { ref, name: typeof entry.name === "string" ? entry.name : undefined, file, meta };
  });
  return { book, sheets };
}

export type IdSource = {
  sheetId?: (sheet: number) => string;
  rowId?: (sheet: number, row: number) => string;
  colId?: (sheet: number, col: number) => string;
  origin?: unknown;
};

/** Write a parsed workbook into `doc` (empty) in one transaction. */
export function bookToDoc(parsed: ParsedBook, doc: Y.Doc, ids: IdSource = {}): void {
  const columnsOf = parsed.sheets.map((sheet) => sheet.file.columns);
  const refSheets: RefSheet[] = parsed.sheets.map((sheet, s) => {
    const taken = new Set<string>();
    const cols = (columnsOf[s] ?? []).map((column, c) => {
      const colId = ids.colId?.(s, c) ?? newColId(taken);
      taken.add(colId);
      return { colId, ref: column.ref ?? "", header: sheet.file.header[c] ?? "" };
    });
    const rowIds = sheet.file.rows.map((_, r) => ids.rowId?.(s, r) ?? newRowId());
    return { sheetId: ids.sheetId?.(s) ?? newSheetId(), ref: sheet.ref, cols, rowIds };
  });
  const byRef = new Map(refSheets.map((sheet) => [sheet.ref, sheet]));
  const byId = new Map(refSheets.map((sheet) => [sheet.sheetId, sheet]));

  doc.transact(() => {
    const book = bookOf(doc);
    for (const [key, value] of Object.entries(parsed.book)) book.set(key, value);
    const sheetsMap = sheetsOf(doc);
    parsed.sheets.forEach((sheet, s) => {
      const ref = refSheets[s] as RefSheet;
      const scope: RefScope = {
        self: ref,
        byRef: (r) => byRef.get(r) ?? null,
        byId: (id) => byId.get(id) ?? null,
      };
      const map = newSheetMap(sheet.ref, sheet.name);
      sheetsMap.set(ref.sheetId, map);
      const p = partsOf(map);
      for (const [key, value] of Object.entries(sheet.meta)) {
        if (key === "row_heights" || key === "cells" || key === "merges") continue;
        if (key === VALIDATE_KEY) p.meta.set(key, rulesToDoc(value, ref.cols, ref.rowIds));
        else if (key !== HIDDEN_ROWS) p.meta.set(key, value);
        else
          for (const id of hiddenRowsToIds(value, ref.rowIds) ?? [])
            p.meta.set(HIDDEN_ROW_PREFIX + id, true);
      }
      // Merges are kept by id in the doc (merges.ts); the file's addresses are read here.
      const merges = mergesFromFile(sheet.meta.merges, scope);
      writeMergeIds(p.meta, merges);
      // Single-cell wrap goes to the editor's by-row-id styles; type, format and original-formula
      // overrides move to ids (§3.7), so they follow sorts. The other overrides stay as written.
      const cellsIn = wrapFromFile(sheet.meta.cells, ref);
      const held = cellMetaFromFile(cellsIn.rest, ref);
      if (Object.keys(held.meta).length) p.meta.set(CELL_META, held.meta);
      if (Object.keys(held.rest).length) p.meta.set("cells", held.rest);
      writeWrapStyles(p.meta, cellsIn.wrap);
      const heights = rowHeightsFromFile(sheet.meta.row_heights, ref.rowIds);
      if (heights) writeRowHeights(p.meta, heights);
      (columnsOf[s] ?? []).forEach((column, c) => {
        const { ref: colRef, name, type, ...rest } = column;
        const colMap = new Y.Map<unknown>();
        colMap.set("ref", colRef ?? "");
        if (name !== undefined) colMap.set("name", name);
        if (type !== undefined) colMap.set("type", type);
        if (Object.keys(rest).length > 0) colMap.set("rest", rest);
        p.colData.set(ref.cols[c]?.colId as string, colMap);
      });
      p.colOrder.push(ref.cols.map((col) => col.colId));
      sheet.file.rows.forEach((row, r) => {
        const cells = new Y.Map<string>();
        row.forEach((text, c) => {
          // Empty cells are omitted (spike 4: −23 to −29% sidecar with short ids).
          if (text === "") return;
          const colId = ref.cols[c]?.colId;
          if (colId) cells.set(colId, text.startsWith("=") ? bookToIdForm(text, scope) : text);
        });
        p.rowData.set(ref.rowIds[r] as string, cells);
      });
      // One push per array: pushing one by one is quadratic in Yjs (spikes 4 and 5).
      p.rowOrder.push(ref.rowIds);
    });
    sheetOrderOf(doc).push(refSheets.map((sheet) => sheet.sheetId));
  }, ids.origin ?? LOCAL);
}

export function textToDoc(
  text: string,
  doc: Y.Doc,
  ids: IdSource = {},
  options: { plainCsv?: boolean } = {},
): void {
  bookToDoc(parseBook(text, options), doc, ids);
}

/** Scope for formulas of one sheet, from the live doc (resolved orders). */
export function docRefScope(
  doc: Y.Doc,
  sheetId: string,
  cache = new Map<string, RefSheet>(),
): RefScope {
  const get = (id: string): RefSheet | null => {
    const hit = cache.get(id);
    if (hit) return hit;
    const map = sheetsOf(doc).get(id);
    if (!map) return null;
    const p = partsOf(map);
    const rowIds = resolveIds(p.rowOrder.toArray(), p.rowData);
    const rowIndex = new Map<string, number>();
    rowIds.forEach((rowId, i) => rowIndex.set(rowId, i));
    const cols = resolveIds(p.colOrder.toArray(), p.colData).map((colId) => {
      const column = readColumn(colId, p.colData.get(colId));
      return { colId, ref: column.ref, header: column.name };
    });
    const sheet = { sheetId: id, ref: String(map.get("ref") ?? ""), cols, rowIds, rowIndex };
    cache.set(id, sheet);
    return sheet;
  };
  const self = get(sheetId);
  if (!self) throw new Error(`no sheet ${sheetId}`);
  return {
    self,
    byId: get,
    byRef: (ref) => {
      for (const id of sheetIds(doc))
        if (String(sheetsOf(doc).get(id)?.get("ref") ?? "") === ref) return get(id);
      return null;
    },
  };
}

function columnDef(map: Y.Map<unknown> | undefined): ColumnDef {
  // An empty ref is no ref: it is never written (a reader would refuse it, §4.4 H4/H6).
  const ref = String(map?.get("ref") ?? "");
  const def: ColumnDef = ref === "" ? {} : { ref };
  const name = map?.get("name");
  const type = map?.get("type");
  if (typeof name === "string") def.name = name;
  if (typeof type === "string") def.type = type as ColumnDef["type"];
  const rest = map?.get("rest");
  if (rest && typeof rest === "object")
    for (const [key, value] of Object.entries(rest as Record<string, unknown>)) def[key] = value;
  // A width set in the grid lives on the column map; it wins over the file's (spike 6).
  const width = map?.get("width");
  if (typeof width === "number") def.width = width;
  // Same for `hidden`: a grid toggle wins over the file's value; false is the default, not written.
  const hidden = map?.get("hidden");
  if (hidden === true) def.hidden = true;
  else if (hidden === false) delete def.hidden;
  return def;
}

function ordered(record: Record<string, unknown>, preferred: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of preferred) if (key in record) out[key] = record[key];
  for (const key of Object.keys(record)) if (!(key in out)) out[key] = record[key];
  return out;
}

/** Spec §3.8 `row_heights` (data row number from 1 → px) to heights by row id. */
export function rowHeightsFromFile(
  value: unknown,
  rowIds: string[],
): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, number> = {};
  for (const [key, px] of Object.entries(value as Record<string, unknown>)) {
    const row = Number(key);
    const id = Number.isInteger(row) ? rowIds[row - 1] : undefined;
    if (id !== undefined && typeof px === "number" && Number.isFinite(px) && px > 0)
      out[id] = Math.min(MAX_ROW_HEIGHT, Math.round(px));
  }
  return Object.keys(out).length ? out : null;
}

/** Heights by row id back to the file's row numbers; rows that are gone drop out. */
function rowHeightsToFile(heights: RowHeightMap, rowIds: string[]): Record<string, number> | null {
  const out: Record<string, number> = {};
  rowIds.forEach((id, i) => {
    if (typeof heights[id] === "number") out[String(i + 1)] = heights[id];
  });
  return Object.keys(out).length ? out : null;
}

/** One sheet as a YcsvFile (file-form cells), plus its meta. */
export function sheetToFile(
  doc: Y.Doc,
  sheetId: string,
  cache?: Map<string, RefSheet>,
): { file: YcsvFile; meta: Record<string, unknown> } {
  const scope = docRefScope(doc, sheetId, cache);
  const p = partsOf(sheetsOf(doc).get(sheetId) as Y.Map<unknown>);
  const colDefs = scope.self.cols.map((col) => columnDef(p.colData.get(col.colId)));
  const rows = scope.self.rowIds.map((rowId) => {
    const cells = p.rowData.get(rowId);
    return scope.self.cols.map((col) => {
      const text = cells?.get(col.colId) ?? "";
      return text.startsWith("=") ? bookToFileForm(text, scope) : text;
    });
  });
  const meta: Record<string, unknown> = {};
  const hiddenIds: string[] = [];
  p.meta.forEach((value, key) => {
    // `_` keys are editor-only state (cell style overrides by row id) and stay out of the file.
    if (key.startsWith("_") || key === "row_heights" || key === "cells") return;
    if (key.startsWith(HIDDEN_ROW_PREFIX)) {
      if (value === true) hiddenIds.push(key.slice(HIDDEN_ROW_PREFIX.length));
      return;
    }
    if (key === VALIDATE_KEY) {
      const rules = rulesToFile(value, scope.self.cols, scope.self.rowIds, scope.self.rowIndex);
      if (rules) meta[key] = rules;
      return;
    }
    meta[key] = value;
  });
  const merges = mergesToFile(readMergeIds(p.meta), scope);
  if (merges.length) meta.merges = merges;
  const numbers = hiddenRowsToNumbers(hiddenIds, scope.self.rowIndex ?? new Map());
  if (numbers.length > 0) meta[HIDDEN_ROWS] = numbers;
  const held = p.meta.get(CELL_META) as CellMetaMap | undefined;
  const wrapped = wrapToFile(p.meta.get("cells"), readWrapStyles(p.meta), scope.self);
  const cells =
    held && Object.keys(held).length ? cellMetaToFile(held, wrapped, scope.self) : wrapped;
  if (cells) meta.cells = cells;
  const heights = rowHeightsToFile(readRowHeights(p.meta), scope.self.rowIds);
  if (heights) meta.row_heights = heights;
  const hasHeader = meta.header !== false;
  const header = hasHeader
    ? colDefs.map((col) => (typeof col.name === "string" ? col.name : (col.ref ?? "")))
    : [];
  return {
    file: { frontmatter: { columns: colDefs }, columns: colDefs, header, rows, hasHeader },
    meta,
  };
}

/** The canonical YCSV text of the workbook (what a save sends as the document half). */
export function docToText(doc: Y.Doc): string {
  const dialect = csvDialectOf(doc);
  if (dialect) return docToCsv(doc, dialect);
  return docToYcsv(doc);
}

/** The plain-CSV dialect when the workbook was read from a file without frontmatter. */
export function csvDialectOf(doc: Y.Doc): CsvDialect | null {
  const value = bookOf(doc).get(CSV_DIALECT_KEY);
  return value && typeof value === "object" ? (value as CsvDialect) : null;
}

/** §7.5 back to plain CSV: a literal's text without its `'`. */
const modelCellToCsv = (text: string): string => (text.startsWith("'") ? text.slice(1) : text);

/**
 * The first sheet as plain CSV in the dialect it was read with (§2.4). Only values: what
 * CSV cannot hold (formats, other sheets) is not written; see `csv-mode.ts`.
 */
export function docToCsv(doc: Y.Doc, dialect: CsvDialect): string {
  const first = sheetIds(doc)[0];
  if (!first) return "";
  const { file } = sheetToFile(doc, first);
  const rows = file.rows.map((row) => row.map(modelCellToCsv));
  const text = serializeCsv(file.hasHeader === false ? rows : [file.header, ...rows], dialect);
  return dialect.bom ? `\uFEFF${text}` : text;
}

/** The canonical YCSV text of the workbook, frontmatter always. */
export function docToYcsv(doc: Y.Doc): string {
  const ids = sheetIds(doc);
  // Spec §3.1: writers write `ycsv_version` (a workbook read from plain CSV has none yet).
  const book: Record<string, unknown> = { ycsv_version: 1 };
  bookOf(doc).forEach((value, key) => {
    // `_` keys are editor-only (the CSV dialect, …).
    if (!key.startsWith("_")) book[key] = value;
  });
  const cache = new Map<string, RefSheet>();
  const only = ids.length === 1 ? sheetsOf(doc).get(ids[0] as string) : undefined;
  if (only && only.get("ref") === SINGLE_SHEET_REF && only.get("name") === undefined) {
    const { file, meta } = sheetToFile(doc, ids[0] as string, cache);
    // One frontmatter holds both: only when no sheet key would overwrite a book key.
    // §3.1: `tab_color` and `hidden` are sheet keys only; they need the `sheets:` form.
    if (
      !("tab_color" in meta) &&
      !("hidden" in meta) &&
      !Object.keys(meta).some((key) => key in book)
    )
      return serialize({ ...file, frontmatter: { ...book, columns: file.columns, ...meta } });
  }
  const sheets = ids.map((id) => {
    const map = sheetsOf(doc).get(id) as Y.Map<unknown>;
    const { file, meta } = sheetToFile(doc, id, cache);
    const entry: Record<string, unknown> = {
      ref: map.get("ref"),
      ...meta,
      header: file.hasHeader !== false,
      columns: file.columns,
    };
    if (typeof map.get("name") === "string") entry.name = map.get("name");
    return {
      entry: ordered(entry, SHEET_PREFERRED),
      body: serializeCsv(file.hasHeader === false ? file.rows : [file.header, ...file.rows]),
    };
  });
  const yaml = YAML.stringify(
    ordered({ ...book, sheets: sheets.map((s) => s.entry) }, PREFERRED_KEYS),
    {
      indent: 2,
      lineWidth: 0,
      singleQuote: false,
      nullStr: "",
    },
  );
  return `---\n${yaml}${sheets.map((s) => `---\n${s.body}`).join("")}`;
}

/** File-form cells of one sheet (tests read this as `window.__sheet.cells()`). */
export function sheetCells(doc: Y.Doc, sheetId: string): string[][] {
  return sheetToFile(doc, sheetId).file.rows;
}
