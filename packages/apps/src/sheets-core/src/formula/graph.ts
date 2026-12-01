import type { Node } from "./ast";
import {
  HEADER_ROW,
  columnsBetween,
  evalNode,
  isCellError,
  type CellError,
  type EvalCtx,
  type Value,
} from "./eval";
import { parseFormula } from "./parser";

export type RawCells = Map<string, string>;
export type Values = Map<string, Value>;

const AST_CACHE_LIMIT = 10_000;
const astCache = new Map<string, Node | CellError>();
let astMisses = 0;

export function astFor(src: string): Node | CellError {
  const hit = astCache.get(src);
  if (hit !== undefined) return hit;
  if (astCache.size >= AST_CACHE_LIMIT) astCache.clear();
  astMisses += 1;
  let n: Node | CellError;
  try {
    n = parseFormula(src.slice(1));
    // A very deep formula (thousands of chained `+`) would overflow the stack in every
    // recursive walk after this one (dependencies, evaluation): refuse it here, once.
    if (astDepth(n) > MAX_AST_DEPTH) n = "#VALUE";
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    n = isCellError(message) ? message : "#SYNTAX";
  }
  astCache.set(src, n);
  return n;
}

/** Deeper than any real formula (a sum of a thousand cells), far below the stack limit. */
export const MAX_AST_DEPTH = 1000;

/** The nesting depth of a formula tree, without recursion. */
export function astDepth(root: Node): number {
  let max = 0;
  const stack: [Node, number][] = [[root, 1]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [Node, number];
    if (depth > max) max = depth;
    if (node.k === "bin") stack.push([node.l, depth + 1], [node.r, depth + 1]);
    else if (node.k === "unary") stack.push([node.arg, depth + 1]);
    else if (node.k === "call") for (const arg of node.args) stack.push([arg, depth + 1]);
  }
  return max;
}

/** One cell's value; an error inside one formula never stops the rest of the sheet. */
export function evalCell(ast: Node, ctx: EvalCtx): Value {
  try {
    return evalNode(ast, ctx);
  } catch {
    return "#VALUE";
  }
}

export function astCacheStats(): { entries: number; misses: number } {
  return { entries: astCache.size, misses: astMisses };
}

export function resetAstCache(): void {
  astCache.clear();
  astMisses = 0;
  depCache.clear();
}

type Item = { ast: Node | null; literal?: Value };

function literal(raw: string): Value {
  if (raw === "") return "";
  // §7.5: a leading ' makes the rest text ('007, '=not a formula); '' is a real apostrophe.
  if (raw.charCodeAt(0) === 39) return raw.slice(1);
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
}

function splitKey(key: string): { col: string; row: string } {
  const at = key.indexOf("@");
  return { col: key.slice(0, at), row: key.slice(at + 1) };
}

function orderedKeys(raw: RawCells, rowOrder: string[]): string[] {
  const byRow = new Map<string, string[]>();
  for (const key of raw.keys()) {
    const { col, row } = splitKey(key);
    const cols = byRow.get(row);
    if (cols) cols.push(col);
    else byRow.set(row, [col]);
  }
  for (const cols of byRow.values()) cols.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const keys: string[] = [];
  const seen = new Set<string>();
  const pushRow = (row: string) => {
    seen.add(row);
    for (const col of byRow.get(row) ?? []) keys.push(`${col}@${row}`);
  };
  for (const row of rowOrder) pushRow(row);
  for (const row of [...byRow.keys()].filter((row) => !seen.has(row)).sort()) pushRow(row);
  return keys;
}

export type AstDeps = {
  sameRowCols: string[];
  /** `sheet`: another sheet's id (integration slice); absent = the formula's own sheet. */
  absolute: { col: string; row: string; sheet?: string }[];
  ranges: { col: string; from: string; to: string; col2?: string; sheet?: string }[];
};

const depCache = new Map<string, { columnsKey: string; deps: AstDeps }>();

export function astDeps(node: Node, isColumn: (path: string) => boolean): AstDeps {
  const out: AstDeps = { sameRowCols: [], absolute: [], ranges: [] };
  walkAst(node, isColumn, out);
  return out;
}

function walkAst(node: Node, isColumn: (path: string) => boolean, out: AstDeps): void {
  switch (node.k) {
    case "ref":
      out.absolute.push(
        node.sheet === undefined
          ? { col: node.col, row: node.row }
          : { col: node.col, row: node.row, sheet: node.sheet },
      );
      break;
    case "range":
      out.ranges.push({
        col: node.col,
        from: node.from,
        to: node.to,
        col2: node.col2,
        sheet: node.sheet,
      });
      break;
    case "this":
      // Another sheet's "same place" row moves with that sheet's rows: depend on its column.
      if (node.sheet === undefined) out.sameRowCols.push(node.col);
      else out.ranges.push({ col: node.col, from: "*", to: "*", sheet: node.sheet });
      break;
    case "name":
      // A bare column is the whole column.
      if (
        node.sheet === undefined &&
        !node.path.includes(".") &&
        !node.path.startsWith("#") &&
        isColumn(node.path)
      )
        out.ranges.push({ col: node.path, from: "*", to: "*" });
      break;
    case "call":
      for (const arg of node.args) walkAst(arg, isColumn, out);
      break;
    case "unary":
      walkAst(node.arg, isColumn, out);
      break;
    case "bin":
      walkAst(node.l, isColumn, out);
      walkAst(node.r, isColumn, out);
      break;
    default:
      break;
  }
}

/** A range end as a row index: a row id, `*` (first / last data row) or `@` (own row). */
export function rangeIndex(
  end: string,
  currentRow: string,
  rowOrder: readonly string[],
  rowIndex: ReadonlyMap<string, number>,
  first: boolean,
): number | undefined {
  // The names row is no data row and no edit changes it: it comes before the first one.
  if (end === HEADER_ROW) return -1;
  if (end === "*") return rowOrder.length === 0 ? undefined : first ? 0 : rowOrder.length - 1;
  return rowIndex.get(end === "@" ? currentRow : end);
}

export function cellDeps(
  deps: AstDeps,
  currentRow: string,
  rowOrder: string[],
  rowIndex: ReadonlyMap<string, number>,
  colOrder?: readonly string[],
): string[] {
  const keys: string[] = [];
  for (const col of deps.sameRowCols) keys.push(`${col}@${currentRow}`);
  for (const ref of deps.absolute) if (ref.sheet === undefined) keys.push(`${ref.col}@${ref.row}`);
  for (const range of deps.ranges) {
    if (range.sheet !== undefined) continue;
    const start = rangeIndex(range.from, currentRow, rowOrder, rowIndex, true);
    const end = rangeIndex(range.to, currentRow, rowOrder, rowIndex, false);
    if (start === undefined || end === undefined) continue;
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    const cols = columnsBetween(colOrder, range.col, range.col2) ?? [range.col];
    for (let i = lo; i <= hi; i += 1) {
      const row = rowOrder[i];
      if (!row) continue;
      for (const col of cols) keys.push(`${col}@${row}`);
    }
  }
  return keys;
}

function cachedAstDeps(
  src: string,
  ast: Node,
  isColumn: (path: string) => boolean,
  columnsKey: string,
): AstDeps {
  const hit = depCache.get(src);
  if (hit && hit.columnsKey === columnsKey) return hit.deps;
  const deps = astDeps(ast, isColumn);
  depCache.set(src, { columnsKey, deps });
  return deps;
}

function lookupDef(defs: Record<string, unknown>, path: string): Value | undefined {
  let current: unknown = defs;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current === "number" || typeof current === "string" || typeof current === "boolean") {
    if (typeof current === "string" && isCellError(current)) return current;
    return current;
  }
  return undefined;
}

export function evaluateAll(
  raw: RawCells,
  rowOrder: string[],
  defs: Record<string, unknown>,
  columnRefs: readonly string[],
): Values {
  const rowIndex = new Map<string, number>();
  rowOrder.forEach((id, i) => rowIndex.set(id, i));
  const columnRefSet = new Set(columnRefs);
  const columnsKey = [...columnRefSet].sort().join("\0");
  const isColumn = (path: string) => columnRefSet.has(path);

  const items = new Map<string, Item>();
  for (const key of orderedKeys(raw, rowOrder)) {
    const text = raw.get(key) ?? "";
    if (!text.startsWith("=")) {
      items.set(key, { ast: null, literal: literal(text) });
      continue;
    }
    const parsed = astFor(text);
    if (typeof parsed === "string") items.set(key, { ast: null, literal: parsed });
    else items.set(key, { ast: parsed });
  }

  const values: Values = new Map();
  const color = new Map<string, "white" | "grey" | "black">();
  const cycle = new Set<string>();
  const ctx: EvalCtx = {
    cell: (col, row) => {
      if (!rowIndex.has(row)) return "#REF";
      const key = `${col}@${row}`;
      return values.has(key) ? (values.get(key) as Value) : "";
    },
    def: (path) => lookupDef(defs, path),
    rowIndex,
    rowOrder,
    currentRow: "",
    isColumn,
    colOrder: columnRefs,
  };

  const visit = (key: string, stack: string[]) => {
    const item = items.get(key);
    if (!item) return;
    color.set(key, "grey");
    stack.push(key);
    if (item.ast) {
      const { row } = splitKey(key);
      const deps = cellDeps(
        cachedAstDeps(raw.get(key) ?? "", item.ast, isColumn, columnsKey),
        row,
        rowOrder,
        rowIndex,
        columnRefs,
      );
      for (const dep of deps) {
        const state = color.get(dep) ?? "white";
        if (state === "grey") {
          for (const stacked of stack) cycle.add(stacked);
          cycle.add(dep);
        } else if (state === "white" && items.has(dep)) {
          visit(dep, stack);
        }
      }
    }
    stack.pop();
    color.set(key, "black");
    if (cycle.has(key)) {
      values.set(key, "#CYCLE");
      return;
    }
    if (!item.ast) {
      values.set(key, item.literal ?? "");
      return;
    }
    ctx.currentRow = splitKey(key).row;
    values.set(key, evalCell(item.ast, ctx));
  };

  for (const key of items.keys()) {
    if ((color.get(key) ?? "white") === "white") visit(key, []);
  }
  return values;
}
