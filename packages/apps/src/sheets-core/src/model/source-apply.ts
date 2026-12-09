import { YAMLError } from "yaml";
import * as Y from "yjs";
import { CELL_META, cellMetaFromFile } from "./cell-meta";
import {
  CSV_DIALECT_KEY,
  csvDialectOf,
  hiddenRowsToIds,
  parseBook,
  rowHeightsFromFile,
  type ParsedBook,
} from "./file";
import { writeWrapStyles, wrapFromFile } from "./cell-wrap-file";
import { writeRowHeights } from "./ops";
import { newColId, newRowId, newSheetId } from "./ids";
import { MERGES, mergesFromFile } from "./merges";
import { rulesToDoc, VALIDATE_KEY } from "./range-rules";
import { resolveOrder } from "./order";
import { bookToIdForm, type RefScope, type RefSheet } from "./refs";
import {
  bookOf,
  HIDDEN_ROW_PREFIX,
  LOCAL,
  newSheetMap,
  partsOf,
  sheetIds,
  sheetOrderOf,
  sheetsOf,
  type SheetParts,
} from "./workbook";
import { withCellBudget } from "../ycsv/parse";

type ParsedSheet = ParsedBook["sheets"][number];

/**
 * Edited YCSV source → the live workbook doc (the Source view). Unlike `bookToDoc`, this
 * writes into a doc that already has content, and only changes what differs, so ids stay:
 * a sheet keeps its id by ref, a column by ref within its sheet, a row by position. Row-keyed
 * editor state (`_` meta keys such as cell styles) and grid widths therefore survive an edit.
 * One transaction with the LOCAL origin, so it is one undo step.
 */
export type SourceProblem = { message: string; line?: number };

export type SourceResult = { ok: true } | { ok: false; problem: SourceProblem };

/** Parse first; a parse error leaves the doc untouched. */
export function applySourceText(doc: Y.Doc, text: string, origin: unknown = LOCAL): SourceResult {
  let parsed: ParsedBook;
  try {
    // A `.csv` stays plain CSV: a first line `---` is a cell, not frontmatter.
    parsed = withCellBudget(() => parseBook(text, { plainCsv: csvDialectOf(doc) !== null }));
  } catch (error) {
    return { ok: false, problem: sourceProblem(error) };
  }
  applyParsedBook(doc, parsed, origin);
  return { ok: true };
}

function sourceProblem(error: unknown): SourceProblem {
  const message = (error instanceof Error ? error.message : String(error)).replace(/^YCSV: /, "");
  // YAML lines count from the frontmatter's first line; the file has `---` above it.
  if (error instanceof YAMLError && error.linePos?.[0]) {
    // Its own "at line N, column M:" counts from the frontmatter, so drop it for ours.
    const first = (message.split("\n")[0] as string).replace(/ at line \d+, column \d+:?$/, "");
    return { message: first, line: error.linePos[0].line + 1 };
  }
  return { message };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function setIfChanged(map: Y.Map<unknown>, key: string, value: unknown): void {
  if (value === undefined) {
    if (map.has(key)) map.delete(key);
  } else if (!sameJson(map.get(key), value)) map.set(key, value);
}

function replaceOrder(order: Y.Array<string>, ids: string[]): void {
  if (sameJson(order.toArray(), ids)) return;
  order.delete(0, order.length);
  order.push(ids);
}

/** How an order array becomes `ids`: the Source view replaces it; a version restore edits it. */
export type OrderWriter = (order: Y.Array<string>, data: Y.Map<unknown>, ids: string[]) => void;

const replaceOrderWriter: OrderWriter = (order, _data, ids) => replaceOrder(order, ids);

/** The first sheet id per ref, in the doc's sheet order. */
export function sheetIdsByRef(doc: Y.Doc): Map<string, string> {
  const sheetsMap = sheetsOf(doc);
  const byRef = new Map<string, string>();
  for (const id of sheetIds(doc)) {
    const ref = String(sheetsMap.get(id)?.get("ref") ?? "");
    if (!byRef.has(ref)) byRef.set(ref, id);
  }
  return byRef;
}

/** Column ids for a parsed sheet: kept by ref within the sheet, new ones from `newCol`. */
export function planColumns(
  sheet: ParsedSheet,
  p: SheetParts | null,
  newCol: (taken: { has(id: string): boolean }) => string = newColId,
): { cols: RefSheet["cols"]; colByRef: Map<string, string> } {
  const colByRef = new Map<string, string>();
  const taken = new Set<string>(p ? Array.from(p.colData.keys()) : []);
  if (p) {
    for (const colId of resolveOrder(p.colOrder.toArray(), p.colData)) {
      const ref = String(p.colData.get(colId)?.get("ref") ?? "");
      if (!colByRef.has(ref)) colByRef.set(ref, colId);
    }
  }
  const used = new Set<string>();
  const cols = sheet.file.columns.map((column, c) => {
    const ref = column.ref ?? "";
    let colId = colByRef.get(ref);
    if (!colId || used.has(colId)) {
      colId = newCol(taken);
      taken.add(colId);
    }
    used.add(colId);
    return { colId, ref, header: sheet.file.header[c] ?? "" };
  });
  return { cols, colByRef };
}

export function applyParsedBook(doc: Y.Doc, parsed: ParsedBook, origin: unknown = LOCAL): void {
  const existingByRef = sheetIdsByRef(doc);
  const sheetsMap = sheetsOf(doc);
  // Ids first (formulas need the whole workbook's scope before any cell is written).
  const refSheets: RefSheet[] = parsed.sheets.map((sheet) => {
    const sheetId = existingByRef.get(sheet.ref) ?? newSheetId();
    const map = sheetsMap.get(sheetId);
    const p = map ? partsOf(map) : null;
    const { cols } = planColumns(sheet, p);
    const oldRows = p ? resolveOrder(p.rowOrder.toArray(), p.rowData) : [];
    const rowIds = sheet.file.rows.map((_, r) => oldRows[r] ?? newRowId());
    return { sheetId, ref: sheet.ref, cols, rowIds };
  });
  doc.transact(() => writeParsedBook(doc, parsed, refSheets, replaceOrderWriter), origin);
}

/**
 * Writes a parsed book into a doc that already has content, with the ids planned in
 * `refSheets` (one per parsed sheet), changing only what differs. Runs in the caller's
 * transaction. Row-keyed editor state (`_` meta keys) and grid widths survive.
 */
export function writeParsedBook(
  doc: Y.Doc,
  parsed: ParsedBook,
  refSheets: RefSheet[],
  writeOrder: OrderWriter,
): void {
  const sheetsMap = sheetsOf(doc);
  const byRef = new Map(refSheets.map((sheet) => [sheet.ref, sheet]));
  const byId = new Map(refSheets.map((sheet) => [sheet.sheetId, sheet]));
  const book = bookOf(doc);
  // The file's mode (plain CSV or YCSV) belongs to the file, not to the edited text.
  const { [CSV_DIALECT_KEY]: _dialect, ...fields } = parsed.book;
  const bookWant: Record<string, unknown> = book.has(CSV_DIALECT_KEY)
    ? { ...fields, [CSV_DIALECT_KEY]: book.get(CSV_DIALECT_KEY) }
    : fields;
  for (const key of Array.from(book.keys())) if (!(key in bookWant)) book.delete(key);
  for (const [key, value] of Object.entries(bookWant)) setIfChanged(book, key, value);

  const keep = new Set(refSheets.map((sheet) => sheet.sheetId));
  for (const id of Array.from(sheetsMap.keys())) if (!keep.has(id)) sheetsMap.delete(id);

  parsed.sheets.forEach((sheet, s) => {
    const ref = refSheets[s] as RefSheet;
    const scope: RefScope = {
      self: ref,
      byRef: (r) => byRef.get(r) ?? null,
      byId: (id) => byId.get(id) ?? null,
    };
    let map = sheetsMap.get(ref.sheetId);
    if (!map) {
      map = newSheetMap(sheet.ref, sheet.name);
      sheetsMap.set(ref.sheetId, map);
    }
    setIfChanged(map, "ref", sheet.ref);
    setIfChanged(
      map,
      "name",
      sheet.name !== undefined && sheet.name !== sheet.ref ? sheet.name : undefined,
    );
    const p = partsOf(map);

    // Meta: file keys follow the source; `_` keys are editor state and stay.
    const metaWant: Record<string, unknown> = { ...sheet.meta };
    if ("hidden_rows" in metaWant) {
      for (const id of hiddenRowsToIds(metaWant.hidden_rows, ref.rowIds) ?? [])
        metaWant[HIDDEN_ROW_PREFIX + id] = true;
      delete metaWant.hidden_rows;
    }
    // Range rules are kept by row id in the doc, as when the file was opened (range-rules.ts).
    if (VALIDATE_KEY in metaWant)
      metaWant[VALIDATE_KEY] = rulesToDoc(metaWant[VALIDATE_KEY], ref.cols, ref.rowIds);
    for (const key of Array.from(p.meta.keys()))
      if (!key.startsWith("_") && !(key in metaWant)) p.meta.delete(key);
    for (const [key, value] of Object.entries(metaWant))
      if (key !== "row_heights" && key !== "cells" && key !== "merges")
        setIfChanged(p.meta, key, value);
    // Type, format and original-formula overrides live by id, so they are read back from the
    // text here (and `cells` keeps what is left), as when the file was opened.
    const cellsIn = wrapFromFile(sheet.meta.cells, ref);
    const held = cellMetaFromFile(cellsIn.rest, ref);
    setIfChanged(p.meta, "cells", Object.keys(held.rest).length ? held.rest : undefined);
    setIfChanged(p.meta, CELL_META, Object.keys(held.meta).length ? held.meta : undefined);
    writeWrapStyles(p.meta, cellsIn.wrap);
    // Row heights live by row id in `_rowHeight:<id>` meta keys; the file's row numbers are converted here.
    writeRowHeights(p.meta, rowHeightsFromFile(sheet.meta.row_heights, ref.rowIds) ?? {});
    // Merges are kept by id in the doc; the file's addresses are read here (merges.ts).
    const merges = mergesFromFile(sheet.meta.merges, scope);
    setIfChanged(p.meta, MERGES, merges.length ? merges : undefined);

    // Columns.
    const colIds = ref.cols.map((col) => col.colId);
    const keepCols = new Set(colIds);
    for (const colId of Array.from(p.colData.keys()))
      if (!keepCols.has(colId)) p.colData.delete(colId);
    sheet.file.columns.forEach((column, c) => {
      const colId = colIds[c] as string;
      const { ref: colRef, name, type, width, hidden, ...rest } = column;
      let colMap = p.colData.get(colId);
      if (!colMap) {
        colMap = new Y.Map<unknown>();
        p.colData.set(colId, colMap);
      }
      setIfChanged(colMap, "ref", colRef ?? "");
      setIfChanged(colMap, "name", name);
      setIfChanged(colMap, "type", type);
      setIfChanged(colMap, "rest", Object.keys(rest).length > 0 ? rest : undefined);
      // The width in the file is the grid width (it is written from there).
      setIfChanged(colMap, "width", typeof width === "number" ? width : undefined);
      setIfChanged(colMap, "hidden", hidden === true ? true : undefined);
    });
    writeOrder(p.colOrder, p.colData as Y.Map<unknown>, colIds);

    // Rows.
    const keepRows = new Set(ref.rowIds);
    for (const rowId of Array.from(p.rowData.keys()))
      if (!keepRows.has(rowId)) p.rowData.delete(rowId);
    sheet.file.rows.forEach((row, r) => {
      const rowId = ref.rowIds[r] as string;
      let cells = p.rowData.get(rowId);
      if (!cells) {
        cells = new Y.Map<string>();
        p.rowData.set(rowId, cells);
      }
      const next = new Map<string, string>();
      row.forEach((text, c) => {
        const colId = colIds[c];
        if (!colId || text === "") return;
        next.set(colId, text.startsWith("=") ? bookToIdForm(text, scope) : text);
      });
      for (const colId of Array.from(cells.keys())) if (!next.has(colId)) cells.delete(colId);
      for (const [colId, value] of next) if (cells.get(colId) !== value) cells.set(colId, value);
    });
    writeOrder(p.rowOrder, p.rowData as Y.Map<unknown>, ref.rowIds);
  });
  writeOrder(
    sheetOrderOf(doc),
    sheetsMap as Y.Map<unknown>,
    refSheets.map((sheet) => sheet.sheetId),
  );
}
