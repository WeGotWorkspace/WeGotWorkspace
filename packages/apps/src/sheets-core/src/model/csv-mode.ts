import * as Y from "yjs";
import { detectHeader } from "../ycsv/header";
import { csvDialectOf, sheetToFile } from "./file";
import { BOOK, LOCAL, SHEETS, SHEET_ORDER } from "./workbook";

/**
 * Spec §2.4: a `.csv` stays plain CSV while only values change (values, rows, columns,
 * header text). A YCSV-only feature (formula, type or format, style, a def, a second
 * sheet, freeze, …) makes the editor ask first: save as `.ycsv`, or keep CSV (and the
 * feature is not applied).
 */
export type YcsvOnlyFeature = "formula" | "format" | "sheet" | "setting" | "header";

/** Column keys plain CSV keeps: the header text (`name`, `ref`) and the grid width. */
const CSV_COLUMN_KEYS = new Set(["ref", "name", "width"]);

export function isCsvMode(doc: Y.Doc): boolean {
  return csvDialectOf(doc) !== null;
}

/**
 * Plain CSV cannot store `header` (§2.4): a reader detects it (§4.1). A choice that detection
 * would not make again on the CSV as written is lost on reopen, so it needs a `.ycsv`.
 */
export function headerSurvivesCsv(doc: Y.Doc, sheetId: string): boolean {
  const { file } = sheetToFile(doc, sheetId);
  const rows = file.hasHeader === false ? file.rows : [file.header, ...file.rows];
  return detectHeader(rows) === (file.hasHeader !== false);
}

function rootName(doc: Y.Doc, type: Y.AbstractType<unknown>): string | null {
  let item = type._item;
  let top: Y.AbstractType<unknown> = type;
  while (item) {
    top = item.parent as Y.AbstractType<unknown>;
    item = top._item;
  }
  for (const [name, root] of doc.share) if (root === top) return name;
  return null;
}

/**
 * What a local transaction added that plain CSV cannot hold, or null. Reads only the
 * keys the transaction changed, so it stays cheap on a 250k-cell sheet.
 */
export function ycsvOnlyChange(tr: Y.Transaction, doc: Y.Doc): YcsvOnlyFeature | null {
  if (tr.origin !== LOCAL) return null;
  let found: YcsvOnlyFeature | null = null;
  tr.changed.forEach((keys, type) => {
    if (found) return;
    const root = rootName(doc, type as Y.AbstractType<unknown>);
    if (root === SHEET_ORDER) {
      if ((type as Y.Array<string>).length > 1) found = "sheet";
      return;
    }
    if (root === BOOK) {
      for (const key of keys) if (key && !key.startsWith("_")) found = "setting";
      return;
    }
    if (root !== SHEETS || !(type instanceof Y.Map)) return;
    // Which part of a sheet: its own map (`ref`, `name`), `meta`, a column map or a row's cells.
    const parentKey = type._item?.parentSub ?? null;
    const grand = (type._item?.parent as Y.AbstractType<unknown> | undefined)?._item?.parentSub;
    if (parentKey === "meta") {
      for (const key of keys) if (key !== "header") found = "setting";
      const sheetId = (type._item?.parent as Y.AbstractType<unknown> | undefined)?._item?.parentSub;
      if (!found && keys.has("header") && sheetId && !headerSurvivesCsv(doc, sheetId))
        found = "header";
      return;
    }
    if (grand === "colData") {
      for (const key of keys) if (key && !CSV_COLUMN_KEYS.has(key)) found = "format";
      return;
    }
    if (grand === "rowData") {
      for (const key of keys) {
        const text = key ? type.get(key) : undefined;
        if (typeof text === "string" && text.startsWith("=")) found = "formula";
      }
      return;
    }
    if (type === doc.getMap(SHEETS)) {
      if (doc.getMap(SHEETS).size > 1) found = "sheet";
    }
  });
  return found;
}
