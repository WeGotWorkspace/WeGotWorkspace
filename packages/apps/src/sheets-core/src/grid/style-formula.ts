// Conditional styling (YCSV §3.3.1): evaluate a column's `fill`, `color` and `bold` formulas.
import type { Node } from "../formula/ast";
import { evalNode, isCellError, type EvalCtx, type Value } from "../formula/eval";
import { parseFormula } from "../formula/parser";
import type { CellStyle, SheetColumn } from "../model/view";
import { lookup } from "../engine/engine";
import type { SheetRow, ValueLookup } from "./use-sheet-data";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A style formula that cannot be read is no style (null), not an error. */
const parsed = new Map<string, Node | null>();
function nodeOf(source: string): Node | null {
  let node = parsed.get(source);
  if (node === undefined) {
    try {
      node = parseFormula(source);
    } catch {
      node = null;
    }
    // A file may hold many; a column has a handful. Cap so a hostile file cannot grow it.
    if (parsed.size > 500) parsed.clear();
    parsed.set(source, node);
  }
  return node;
}

/** The value of a style formula for the cell the context's `currentRow` names. */
export function styleFormulaValue(source: string, ctx: EvalCtx): Value | undefined {
  let node = nodeOf(source);
  if (!node) return undefined;
  // `bold: IF(@total > 200)`: with no branches the condition is the answer (§3.3.1).
  if (node.k === "call" && node.fn === "IF" && node.args.length === 1 && node.args[0])
    node = node.args[0];
  try {
    return evalNode(node, ctx);
  } catch {
    return undefined;
  }
}

const truthy = (value: Value | undefined) =>
  value === true || (typeof value === "number" && value !== 0) || value === "TRUE";

/**
 * The style of one cell from its column's conditional formulas, over `own` (static look).
 * A formula only ever adds: a miss, an error or a value that is no colour leaves the static look.
 */
export function conditionalLook(
  col: SheetColumn,
  look: CellStyle | undefined,
  ctx: EvalCtx,
): CellStyle | undefined {
  const formulas = col.styleFormulas;
  if (!formulas) return look;
  let next = look;
  for (const field of ["fill", "color"] as const) {
    const source = formulas[field];
    if (!source) continue;
    const value = styleFormulaValue(source, ctx);
    // A cell's own static colour (format bar on a cell) wins over the column's rule.
    if (typeof value === "string" && !isCellError(value) && HEX.test(value) && !look?.[field])
      next = { ...next, [field]: value };
  }
  if (formulas.bold && !look?.bold && truthy(styleFormulaValue(formulas.bold, ctx)))
    next = { ...next, bold: true };
  return next;
}

/**
 * The evaluation context the rows of one grid render share. Columns read through a cache
 * (one pass per column per change) because a whole-column rule such as duplicates asks for
 * every row of the column for every cell it styles.
 */
export function makeStyleContext(
  values: ValueLookup,
  columns: readonly SheetColumn[],
  rows: readonly SheetRow[],
  defs: Record<string, unknown>,
): EvalCtx {
  const rowOrder = rows.map((row) => row.rowId);
  const rowIndex = new Map(rowOrder.map((id, i) => [id, i]));
  const refs = new Set(columns.map((col) => col.ref));
  const cache = new Map<string, Value[]>();
  const column = (ref: string): Value[] => {
    let list = cache.get(ref);
    if (!list) {
      list = rowOrder.map((id) => values.get(`${ref}@${id}`) ?? "");
      cache.set(ref, list);
    }
    return list;
  };
  return {
    cell: (col, row) => {
      const index = rowIndex.get(row);
      if (index === undefined || !refs.has(col)) return "#REF";
      return column(col)[index] ?? "";
    },
    def: (path) => lookup(defs, path),
    rowIndex,
    rowOrder,
    currentRow: "",
    isColumn: (path) => refs.has(path),
    colOrder: columns.map((col) => col.ref),
  };
}
