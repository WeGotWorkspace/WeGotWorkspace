import * as formulajs from "@formulajs/formulajs";
import type { Node } from "./ast";

export type CellError = "#SYNTAX" | "#REF" | "#NAME" | "#CYCLE" | "#VALUE" | "#DIV/0";
export type Value = number | string | boolean | CellError;

export type EvalCtx = {
  cell: (col: string, row: string) => Value;
  def: (path: string) => Value | undefined;
  rowIndex: ReadonlyMap<string, number>;
  rowOrder: string[];
  /** The row that owns the formula being evaluated. */
  currentRow: string;
  /** Whether `path` is a column ref in this sheet. */
  isColumn: (path: string) => boolean;
  /** Column refs in sheet order, for rectangular ranges. */
  colOrder?: readonly string[];
  /**
   * Integration slice: another sheet of the same workbook, by sheet id (id form `s_x!prijs@r_y`).
   * Null when the sheet is gone. Without it, cross-sheet refs are #REF.
   */
  sheet?: (sheetId: string) => SheetScope | null;
};

/** What a formula needs from another sheet. */
export type SheetScope = {
  cell: (col: string, row: string) => Value;
  rowIndex: ReadonlyMap<string, number>;
  rowOrder: string[];
  colOrder?: readonly string[];
  isColumn: (path: string) => boolean;
};

function scopeOf(ctx: EvalCtx, sheet: string | undefined): SheetScope | null {
  if (sheet === undefined) return ctx;
  return ctx.sheet?.(sheet) ?? null;
}

/** Columns covered by a range, left to right; null when an edge column is unknown. */
export function columnsBetween(colOrder: readonly string[] | undefined, col: string, col2?: string): string[] | null {
  if (!col2 || col2 === col) return [col];
  if (!colOrder) return null;
  const a = colOrder.indexOf(col);
  const b = colOrder.indexOf(col2);
  if (a < 0 || b < 0) return null;
  return colOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
}

const ERRORS = new Set<string>(["#SYNTAX", "#REF", "#NAME", "#CYCLE", "#VALUE", "#DIV/0"]);

export function isCellError(value: unknown): value is CellError {
  return typeof value === "string" && ERRORS.has(value);
}

type Result = Value | Value[];

function rowsBetween(
  rowOrder: string[],
  rowIndex: ReadonlyMap<string, number>,
  from: string,
  to: string,
): string[] | null {
  const start = rowIndex.get(from);
  const end = rowIndex.get(to);
  if (start === undefined || end === undefined) return null;
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  return rowOrder.slice(lo, hi + 1);
}

export function toNumber(value: Value): number | CellError {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === "") return 0;
  if (isCellError(value)) return value;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return "#VALUE";
}

function isTruthy(value: Value): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return value !== "";
}

function compare(op: string, left: Value, right: Value): Value {
  if (op === "=" || op === "<>") {
    const same =
      typeof left === "number" && typeof right === "number" ? left === right : String(left) === String(right);
    return op === "=" ? same : !same;
  }
  if (typeof left === "string" && typeof right === "string" && !isCellError(left) && !isCellError(right)) {
    const order = left.localeCompare(right);
    if (op === "<") return order < 0;
    if (op === ">") return order > 0;
    if (op === "<=") return order <= 0;
    return order >= 0;
  }
  const ln = toNumber(left);
  const rn = toNumber(right);
  if (isCellError(ln)) return ln;
  if (isCellError(rn)) return rn;
  if (op === "<") return ln < rn;
  if (op === ">") return ln > rn;
  if (op === "<=") return ln <= rn;
  return ln >= rn;
}

function arithmetic(op: string, left: Value, right: Value): Value {
  const ln = toNumber(left);
  const rn = toNumber(right);
  if (isCellError(ln)) return ln;
  if (isCellError(rn)) return rn;
  if ((op === "/" || op === "%") && rn === 0) return "#DIV/0";
  if (op === "+") return ln + rn;
  if (op === "-") return ln - rn;
  if (op === "*") return ln * rn;
  if (op === "/") return ln / rn;
  if (op === "%") return ln % rn;
  return ln ** rn;
}

const functions = formulajs as unknown as Record<string, (...args: unknown[]) => unknown>;

function callFunction(fn: string, args: unknown[]): Value {
  const impl = functions[fn];
  if (typeof impl !== "function") return "#NAME";
  try {
    const result = impl(...args);
    if (result === undefined || (typeof result === "number" && Number.isNaN(result))) return "#VALUE";
    if (result instanceof Error) return "#VALUE";
    if (result instanceof Date) {
      if (fn === "TODAY" || fn === "DATE") return result.toISOString().slice(0, 10);
      return result.toISOString();
    }
    if (typeof result === "number" || typeof result === "string" || typeof result === "boolean") {
      if (isCellError(result)) return result;
      return result;
    }
    return "#VALUE";
  } catch {
    return "#VALUE";
  }
}

function evalAny(node: Node, ctx: EvalCtx): Result {
  switch (node.k) {
    case "num":
    case "str":
      return node.v;
    case "ref": {
      const scope = scopeOf(ctx, node.sheet);
      if (!scope || (node.sheet !== undefined && !scope.isColumn(node.col))) return "#REF";
      return scope.cell(node.col, node.row);
    }
    case "name":
      if (node.path === "#REF!") return "#REF";
      // `other!prijs` has no row: "this row" means nothing on another sheet.
      if (node.sheet !== undefined) return "#REF";
      if (!node.path.includes(".") && ctx.isColumn(node.path)) return ctx.cell(node.path, ctx.currentRow);
      return ctx.def(node.path) ?? "#NAME";
    case "range": {
      const scope = scopeOf(ctx, node.sheet);
      if (!scope) return "#REF";
      const rows = rowsBetween(scope.rowOrder, scope.rowIndex, node.from, node.to);
      const cols = columnsBetween(scope.colOrder, node.col, node.col2);
      if (!rows || !cols) return "#REF";
      const values: Value[] = [];
      for (const rowId of rows) {
        for (const col of cols) {
          const value = scope.cell(col, rowId);
          if (isCellError(value)) return value;
          values.push(value);
        }
      }
      return values;
    }
    case "unary": {
      const arg = evalAny(node.arg, ctx);
      if (Array.isArray(arg)) return "#VALUE";
      if (isCellError(arg)) return arg;
      const num = toNumber(arg);
      if (isCellError(num)) return num;
      return -num;
    }
    case "bin": {
      const left = evalAny(node.l, ctx);
      if (Array.isArray(left)) return "#VALUE";
      if (isCellError(left)) return left;
      const right = evalAny(node.r, ctx);
      if (Array.isArray(right)) return "#VALUE";
      if (isCellError(right)) return right;
      if ("+-*/^%".includes(node.op)) return arithmetic(node.op, left, right);
      return compare(node.op, left, right);
    }
    case "call":
      return evalCall(node.fn, node.args, ctx);
    default:
      return "#SYNTAX";
  }
}

function evalCall(fn: string, args: Node[], ctx: EvalCtx): Value {
  if (fn === "OFFSET") return evalOffset(args, ctx);
  if (fn === "IFERROR") {
    // Spike 12: the prototype's errors are strings; formulajs's IFERROR only catches Error objects.
    const first = args[0] ? evalAny(args[0], ctx) : "#VALUE";
    if (Array.isArray(first)) return "#VALUE";
    if (!isCellError(first)) return first;
    const fallback = args[1] ? evalAny(args[1], ctx) : "";
    return Array.isArray(fallback) ? "#VALUE" : fallback;
  }
  if (fn === "IF") {
    const cond = args[0] ? evalAny(args[0], ctx) : "#VALUE";
    if (Array.isArray(cond)) return "#VALUE";
    if (isCellError(cond)) return cond;
    const branch = isTruthy(cond) ? args[1] : args[2];
    if (!branch) return false;
    const chosen = evalAny(branch, ctx);
    if (Array.isArray(chosen)) return "#VALUE";
    return chosen;
  }

  const keepErrors = fn === "ISERROR" || fn === "IFERROR";
  const evaluated: unknown[] = [];
  for (const arg of args) {
    const value = evalAny(arg, ctx);
    if (!Array.isArray(value) && isCellError(value) && !keepErrors) return value;
    evaluated.push(value);
  }
  return callFunction(fn, evaluated);
}

/**
 * Spike 12: OFFSET with a same-row column ref and a constant row offset, so a column formula
 * can name "the previous row" (`OFFSET(saldo,-1,0)`). Before the first data row (the header,
 * row 0) or past the last row it is #REF; Excel would read the header text and give #VALUE!.
 */
function evalOffset(args: Node[], ctx: EvalCtx): Value {
  const [target, rows, cols] = args;
  if (!target || target.k !== "name" || target.sheet !== undefined || !ctx.isColumn(target.path)) return "#VALUE";
  const off = rows ? evalAny(rows, ctx) : 0;
  const colOff = cols ? evalAny(cols, ctx) : 0;
  if (typeof off !== "number" || colOff !== 0) return "#VALUE";
  const here = ctx.rowIndex.get(ctx.currentRow);
  if (here === undefined) return "#REF";
  const row = ctx.rowOrder[here + off];
  if (row === undefined) return "#REF";
  return ctx.cell(target.path, row);
}

export function evalNode(node: Node, ctx: EvalCtx): Value {
  const value = evalAny(node, ctx);
  if (Array.isArray(value)) return "#VALUE";
  return value;
}
