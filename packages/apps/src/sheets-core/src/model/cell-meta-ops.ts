import type * as Y from "yjs";
import { CELL_FORMAT_FIELDS, CELL_META, type CellMeta, type CellMetaMap } from "./cell-meta";
import { LOCAL, partsOf, sheetsOf } from "./workbook";

type SheetRef = { doc: Y.Doc; id: string };

const metaOf = (sheet: SheetRef): Y.Map<unknown> | undefined => {
  const map = sheetsOf(sheet.doc).get(sheet.id);
  return map ? partsOf(map).meta : undefined;
};

export function readCellMeta(sheet: SheetRef): CellMetaMap {
  const raw = metaOf(sheet)?.get(CELL_META);
  return raw && typeof raw === "object" ? (raw as CellMetaMap) : {};
}

/**
 * Merge a patch into the type/format overrides of cells (`undefined` removes a field). One
 * undo step. `replaceFormat` first clears the cell's old type and format fields, so a new
 * type does not keep the options of the old one; the original formula is never touched.
 */
export function patchCellMeta(
  sheet: SheetRef,
  cells: { rowId: string; colId: string }[],
  patch: CellMeta | ((cell: { rowId: string; colId: string }) => CellMeta),
  { replaceFormat = false } = {},
): void {
  if (cells.length === 0) return;
  sheet.doc.transact(() => {
    const meta = metaOf(sheet);
    if (!meta) return;
    const next: CellMetaMap = { ...readCellMeta(sheet) };
    for (const { rowId, colId } of cells) {
      const key = `${rowId}:${colId}`;
      const held: CellMeta = { ...next[key] };
      if (replaceFormat) for (const field of CELL_FORMAT_FIELDS) delete held[field];
      const fields = typeof patch === "function" ? patch({ rowId, colId }) : patch;
      for (const [field, value] of Object.entries(fields)) {
        if (value === undefined) delete held[field as keyof CellMeta];
        else held[field as keyof CellMeta] = value;
      }
      if (Object.keys(held).length) next[key] = held;
      else delete next[key];
    }
    if (Object.keys(next).length) meta.set(CELL_META, next);
    else meta.delete(CELL_META);
  }, LOCAL);
}

/** Drops the original formula of cells that were just given a value of their own. */
export function dropSourceFormulas(meta: Y.Map<unknown>, keys: string[]): void {
  const raw = meta.get(CELL_META) as CellMetaMap | undefined;
  if (!raw) return;
  let next: CellMetaMap | null = null;
  for (const key of keys) {
    const held = (next ?? raw)[key];
    if (!held || held.source_formula === undefined) continue;
    next ??= { ...raw };
    const { source_formula: _gone, ...rest } = held;
    if (Object.keys(rest).length) next[key] = rest;
    else delete next[key];
  }
  if (!next) return;
  if (Object.keys(next).length) meta.set(CELL_META, next);
  else meta.delete(CELL_META);
}
