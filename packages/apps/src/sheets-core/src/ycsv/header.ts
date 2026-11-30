/**
 * Header detection for a sheet without a `header` flag (spec §4.1, rules D1–D7).
 * The first rule that decides wins.
 */
import type { ColumnDef } from "./types";

const NUMBER = /^\s*(-?\d+([.,]\d+)?|\(\d+([.,]\d+)?\))\s*$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$|^\d{2}:\d{2}(:\d{2})?$/;

/** A number, an ISO date or time, a boolean, a formula or a literal (§7). */
function isTyped(value: string): boolean {
  const v = value.trim();
  return (
    NUMBER.test(v) ||
    ISO_DATE_TIME.test(v) ||
    v === "true" ||
    v === "false" ||
    v.startsWith("=") ||
    v.startsWith("'")
  );
}

/** Number, date, boolean or formula: the D6 kinds (a literal is text). */
function isValueKind(value: string): boolean {
  const v = value.trim();
  return v !== "" && !v.startsWith("'") && isTyped(v);
}

const isEmptyRow = (row: readonly string[]) => row.every((cell) => cell.trim() === "");

export function detectHeader(rows: readonly (readonly string[])[], columns?: ColumnDef[]): boolean {
  const first = rows[0];
  // D1
  if (!first || isEmptyRow(first)) return false;
  // D2
  if (columns && columns.length > 0) {
    const names = new Set<string>();
    for (const column of columns) {
      if (typeof column.ref === "string") names.add(column.ref.trim().toLowerCase());
      if (typeof column.name === "string") names.add(column.name.trim().toLowerCase());
    }
    return first.every((cell) => cell.trim() === "" || names.has(cell.trim().toLowerCase()));
  }
  // D3
  if (rows.filter((row) => !isEmptyRow(row)).length < 2) return false;
  // D4
  if (first.some((cell) => cell.trim() === "" || isTyped(cell))) return false;
  // D5
  const seen = new Set<string>();
  for (const cell of first) {
    const key = cell.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
  }
  // D6
  for (let r = 1; r < rows.length; r += 1) {
    if ((rows[r] as string[]).some((cell) => isValueKind(cell))) return true;
  }
  // D7: all text; a header unless a row-1 value occurs again in its own column below.
  for (let c = 0; c < first.length; c += 1) {
    const key = (first[c] as string).trim().toLowerCase();
    for (let r = 1; r < rows.length; r += 1) {
      if (((rows[r] as string[])[c] ?? "").trim().toLowerCase() === key) return false;
    }
  }
  return true;
}
