import type ExcelJS from "exceljs";
import type * as Y from "yjs";
import { readRangeRules, resolveRangeRules } from "../model/range-rules";
import type { ColumnValidation, SheetColumn } from "../model/view";

/** One YCSV rule (§3.3.2) as Excel data validation: lists and number ranges. */
export function excelValidation(v: ColumnValidation): ExcelJS.DataValidation | null {
  if (Array.isArray(v.list))
    return {
      type: "list",
      allowBlank: !v.required,
      formulae: [`"${v.list.map(String).join(",")}"`],
      ...(v.list_warn ? { errorStyle: "warning", showErrorMessage: true } : {}),
    } as ExcelJS.DataValidation;
  if (v.range && (v.range.min !== undefined || v.range.max !== undefined))
    return {
      type: v.range.integer ? "whole" : "decimal",
      operator:
        v.range.min !== undefined && v.range.max !== undefined
          ? "between"
          : v.range.min !== undefined
            ? "greaterThanOrEqual"
            : "lessThanOrEqual",
      allowBlank: !v.required,
      formulae:
        v.range.min !== undefined && v.range.max !== undefined
          ? [v.range.min, v.range.max]
          : [v.range.min ?? v.range.max],
    };
  return null;
}

/**
 * A sheet's validation on the worksheet: each column's rule over its data rows, then the
 * sheet-level rules over their cells, so a later rule wins where they overlap (as in the grid).
 */
export function writeValidations(
  ws: ExcelJS.Worksheet,
  sheet: {
    columns: SheetColumn[];
    rowIds: string[];
    meta: Y.Map<unknown>;
    info: { rows: number };
  },
  headerRows: number,
): void {
  if (sheet.info.rows === 0) return;
  sheet.columns.forEach((col, c) => {
    const rule = col.validate ? excelValidation(col.validate) : null;
    if (!rule) return;
    for (let r = 0; r < sheet.info.rows; r += 1)
      ws.getCell(r + 1 + headerRows, c + 1).dataValidation = rule;
  });
  const rowIndex = new Map(sheet.rowIds.map((id, i) => [id, i] as const));
  const rules = resolveRangeRules(
    readRangeRules(sheet.meta),
    sheet.columns.map((col) => col.ref),
    rowIndex,
  );
  for (const { rule: yrule, r1, r2, c1, c2 } of rules) {
    const rule = excelValidation(yrule);
    if (!rule) continue;
    for (let r = Math.max(r1, 0); r <= Math.min(r2, sheet.info.rows - 1); r += 1)
      for (let c = c1; c <= c2; c += 1) ws.getCell(r + 1 + headerRows, c + 1).dataValidation = rule;
  }
}
