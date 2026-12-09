// Conditional styling (YCSV §3.3.1): evaluate a column's `fill`, `color`, `bold`, `italic`, `underline` and `strikethrough` formulas.
import type { Node } from "../formula/ast";
import { evalNode, isCellError, type EvalCtx, type Value } from "../formula/eval";
import { parseFormula } from "../formula/parser";
import type { CellStyle, ColumnValidation, SheetColumn } from "../model/view";
import type { ColumnType } from "../ycsv/types";
import { cellColumn, type CellMeta } from "../model/cell-meta";
import { lookup } from "../engine/engine";
import { validationProblem } from "../model/validate";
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

/** What the renderer adds to `EvalCtx` for style formulas: the column rules `VALID`/`INVALID` use. */
export type StyleCtx = EvalCtx & {
  /** Does the value meet the `validate` rules of the column `ref`? */
  valid?: (ref: string, value: Value, row: string) => boolean;
};

/**
 * `VALID(@col)` / `INVALID(@col)` (YCSV §3.3.1): whether the cell meets its column's
 * `validate` rules, decided by the same check the grid marks cells with. They are replaced by
 * TRUE()/FALSE() before the formula is evaluated.
 */
function withValidity(node: Node, ctx: StyleCtx): Node {
  switch (node.k) {
    case "call": {
      if ((node.fn === "VALID" || node.fn === "INVALID") && node.args.length === 1) {
        const arg = node.args[0];
        if (arg?.k === "this" && !arg.sheet && ctx.valid) {
          const ok = ctx.valid(arg.col, ctx.cell(arg.col, ctx.currentRow), ctx.currentRow);
          return { k: "call", fn: ok === (node.fn === "VALID") ? "TRUE" : "FALSE", args: [] };
        }
        return { k: "str", v: "#VALUE" };
      }
      return { ...node, args: node.args.map((arg) => withValidity(arg, ctx)) };
    }
    case "bin":
      return { ...node, l: withValidity(node.l, ctx), r: withValidity(node.r, ctx) };
    case "unary":
      return { ...node, arg: withValidity(node.arg, ctx) };
    default:
      return node;
  }
}

const usesValidity = (source: string) => /\b(?:IN)?VALID\s*\(/i.test(source);

/** The value of a style formula for the cell the context's `currentRow` names. */
export function styleFormulaValue(source: string, ctx: StyleCtx): Value | undefined {
  let node = nodeOf(source);
  if (!node) return undefined;
  // `bold: IF(@total > 200)`: with no branches the condition is the answer (§3.3.1).
  if (node.k === "call" && node.fn === "IF" && node.args.length === 1 && node.args[0])
    node = node.args[0];
  try {
    return evalNode(usesValidity(source) ? withValidity(node, ctx) : node, ctx);
  } catch {
    return undefined;
  }
}

const truthy = (value: Value | undefined) =>
  value === true || (typeof value === "number" && value !== 0) || value === "TRUE";

const FLAGS = ["bold", "italic", "underline", "strikethrough"] as const;

/**
 * The style of one cell from its column's conditional formulas, over `look` (the static look).
 * A formula only ever adds: a miss, an error or a value that is no colour leaves the static look.
 */
export function conditionalLook(
  col: SheetColumn,
  look: CellStyle | undefined,
  ctx: StyleCtx,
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
  for (const field of FLAGS) {
    const source = formulas[field];
    if (source && !look?.[field] && truthy(styleFormulaValue(source, ctx)))
      next = { ...next, [field]: true };
  }
  return next;
}

/** What `VALID`/`INVALID` check a cell against: its rule (a range rule or the column's) and its own type. */
export function cellChecker(
  columns: readonly SheetColumn[],
  rows: readonly SheetRow[],
  cellMeta: Record<string, CellMeta | undefined>,
  ruleAt: (r: number, c: number) => ColumnValidation | undefined,
) {
  return (r: number, c: number) => {
    const base = columns[c];
    const own = base ? cellMeta[`${rows[r]?.rowId}:${base.colId}`] : undefined;
    return { rule: ruleAt(r, c), type: base ? cellColumn(base, own).type : undefined };
  };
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
  /** The rule and type a cell is checked against (a range rule, a cell's own type); else the column's. */
  checkAt?: (r: number, c: number) => { rule?: ColumnValidation; type?: ColumnType },
): StyleCtx {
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
  const byRef = new Map(columns.map((col) => [col.ref, col]));
  return {
    // The same check the cell's corner uses (spec §3.3.1): the row being styled picks the rule.
    valid: (ref, value, row) => {
      const r = rowIndex.get(row);
      const c = columns.findIndex((col) => col.ref === ref);
      const check = r !== undefined && c >= 0 ? checkAt?.(r, c) : undefined;
      return check
        ? validationProblem(value, check.rule, defs, check.type) === null
        : validationProblem(value, byRef.get(ref)?.validate, defs, byRef.get(ref)?.type) === null;
    },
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
