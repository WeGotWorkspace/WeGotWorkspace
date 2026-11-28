import { scan, type Span } from "../../ycsv-formula/tokenize";
import { LOCAL, partsOf, sheetsOf, type SheetParts } from "./workbook";
import { resolveOrder } from "./order";
import type { SheetRef } from "./ops";

/**
 * Spike 12: column formulas. One formula per column, stored once on the column
 * (`colData[colId].formula`, id form; in the file `columns[].formula`). A cell of that column
 * with no text of its own is computed; a cell with text is an exception (override).
 *
 * Rules (see docs/spike-12-column-formulas.md):
 * - empty row (§7.2, no stored cell at all) → the column formula gives blank;
 * - `'` (the empty text, §7.5) → deliberately blank exception;
 * - anything else in the cell → exception, kept as is through fill, paste, sort and row moves
 *   because it lives in the row's own map (by row id), like any cell.
 */

function parts(sheet: SheetRef): SheetParts {
  const map = sheetsOf(sheet.doc).get(sheet.id);
  if (!map) throw new Error(`no sheet ${sheet.id}`);
  return partsOf(map);
}

function isCall(spans: Span[], i: number): boolean {
  for (let j = i + 1; j < spans.length; j += 1) {
    const span = spans[j];
    if (span?.t === "ws") continue;
    return span?.t === "op" && span.v === "(";
  }
  return false;
}

/**
 * Id-form formula of the cell in `ownRow` → the same formula as a row-independent text:
 * relative refs to the own row (`prijs@r_own`) become bare same-row refs (`prijs`). Refs to
 * other rows, `$`-locked rows, ranges and other sheets stay. Returns null when the formula
 * still names its own row in a way a bare ref cannot express (a range ending in the own row).
 */
export function toRowIndependent(formula: string, ownRow: string): string {
  if (!formula.startsWith("=")) return formula;
  let spans: Span[];
  try {
    spans = scan(formula.slice(1));
  } catch {
    return formula;
  }
  let out = "=";
  spans.forEach((span, i) => {
    if (span.t !== "ident" || isCall(spans, i) || span.v.includes("!")) {
      out += span.raw;
      return;
    }
    const prev = spans[i - 1];
    const next = spans[i + 1];
    const inRange = (prev?.t === "op" && prev.v === ":") || (next?.t === "op" && next.v === ":");
    if (inRange) {
      out += span.raw;
      return;
    }
    if (span.quoted) {
      if (span.suffix === `@${ownRow}`) out += span.raw.slice(0, span.raw.length - span.suffix.length);
      else out += span.raw;
      return;
    }
    const at = span.v.lastIndexOf("@");
    if (at < 0 || span.v.slice(at + 1) !== ownRow) {
      out += span.raw;
      return;
    }
    out += span.v.slice(0, at);
  });
  return out;
}

export type Detection = {
  /** The row-independent formula most rows share, or null. */
  formula: string | null;
  /** Non-empty rows. */
  rows: number;
  /** Rows whose cell already gives exactly this formula. */
  matches: number;
  /** Row ids whose cell differs (literal, other formula, blank in a non-empty row). */
  exceptions: string[];
};

/**
 * Import / "convert to column formula": is there one formula that most non-empty rows of the
 * column share once own-row refs are made bare? Rows that differ become exceptions.
 * Offered only when `matches` ≥ `minShare` of the non-empty rows and ≥ `minRows`.
 */
export function detectColumnFormula(sheet: SheetRef, colId: string, options: { minShare?: number; minRows?: number } = {}): Detection {
  const p = parts(sheet);
  const minShare = options.minShare ?? 0.9;
  const minRows = options.minRows ?? 3;
  const rowIds = resolveOrder(p.rowOrder.toArray(), p.rowData);
  const counts = new Map<string, number>();
  const normal: (string | null)[] = [];
  let rows = 0;
  for (const rowId of rowIds) {
    const cells = p.rowData.get(rowId);
    if (!cells || cells.size === 0) {
      normal.push(null);
      continue;
    }
    rows += 1;
    const text = cells.get(colId) ?? "";
    const norm = text.startsWith("=") ? toRowIndependent(text, rowId) : null;
    normal.push(norm);
    if (norm) counts.set(norm, (counts.get(norm) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [formula, count] of counts) if (count > bestCount) [best, bestCount] = [formula, count];
  if (best === null || bestCount < minRows || bestCount < rows * minShare) return { formula: null, rows, matches: bestCount, exceptions: [] };
  const exceptions: string[] = [];
  rowIds.forEach((rowId, i) => {
    const cells = p.rowData.get(rowId);
    if (!cells || cells.size === 0) return;
    if (normal[i] !== best) exceptions.push(rowId);
  });
  return { formula: best, rows, matches: bestCount, exceptions };
}

/**
 * Make `formula` (id form, row-independent) the column formula. Cells that already give this
 * formula lose their own text; with `replaceExceptions`, every other cell does too (Excel's
 * "overwrite all cells in this column"), except deliberate literal values when `keepLiterals`.
 * Returns the number of cells that stay exceptions.
 */
export function setColumnFormula(
  sheet: SheetRef,
  colId: string,
  formula: string,
  options: { replaceExceptions?: boolean; keepLiterals?: boolean; keepBlanks?: boolean } = {},
): number {
  let kept = 0;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const column = p.colData.get(colId);
    if (!column) return;
    column.set("formula", formula);
    p.rowData.forEach((cells, rowId) => {
      const text = cells.get(colId);
      if (text === undefined || text === "") {
        // Converting a per-cell column keeps every value: a blank cell in a non-empty row
        // becomes a deliberate blank instead of starting to compute.
        if (options.keepBlanks && cells.size > 0) {
          cells.set(colId, "'");
          kept += 1;
        }
        return;
      }
      const same = text.startsWith("=") && toRowIndependent(text, rowId) === formula;
      const literal = !text.startsWith("=");
      if (same || (options.replaceExceptions && !(options.keepLiterals && literal))) cells.delete(colId);
      else kept += 1;
    });
  }, LOCAL);
  return kept;
}

/** The user typed a formula into one cell and chose "Use for the whole column". */
export function applyCellToColumn(sheet: SheetRef, rowId: string, colId: string, options: { replaceExceptions?: boolean } = {}): { formula: string; kept: number } | null {
  const p = parts(sheet);
  const text = p.rowData.get(rowId)?.get(colId) ?? "";
  if (!text.startsWith("=")) return null;
  const formula = toRowIndependent(text, rowId);
  const kept = setColumnFormula(sheet, colId, formula, { replaceExceptions: options.replaceExceptions, keepLiterals: true });
  return { formula, kept };
}

/** Back to per-cell formulas: every computed cell gets the formula as its own text. */
export function columnFormulaToCells(sheet: SheetRef, colId: string): number {
  let written = 0;
  sheet.doc.transact(() => {
    const p = parts(sheet);
    const column = p.colData.get(colId);
    const formula = column?.get("formula");
    if (!column || typeof formula !== "string") return;
    p.rowData.forEach((cells) => {
      if (cells.size === 0) return; // empty row stays empty
      const own = cells.get(colId);
      if (own === "'") cells.delete(colId); // deliberately blank → plain blank
      else if (own === undefined || own === "") {
        cells.set(colId, formula);
        written += 1;
      }
    });
    column.delete("formula");
  }, LOCAL);
  return written;
}

/** Convert a per-cell column into a column formula when detection finds one. */
export function cellsToColumnFormula(sheet: SheetRef, colId: string, options?: { minShare?: number; minRows?: number }): Detection {
  const found = detectColumnFormula(sheet, colId, options);
  if (found.formula) setColumnFormula(sheet, colId, found.formula, { keepBlanks: true });
  return found;
}

/** Remove one cell's exception: it is computed by the column formula again. */
export function resetToColumnFormula(sheet: SheetRef, rowId: string, colId: string): void {
  sheet.doc.transact(() => {
    parts(sheet).rowData.get(rowId)?.delete(colId);
  }, LOCAL);
}
