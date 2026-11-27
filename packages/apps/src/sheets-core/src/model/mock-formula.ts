import { findColumnIndex } from "./cell-refs";
import type { Sheet } from "./workbook-types";

/**
 * A stand-in for the formula engine (#2435/#2436) so the mock workbook shows values:
 * same-sheet refs (`prijs3`, `'Prijs incl. BTW'3`), ranges (`totaal1:totaal9`), numbers,
 * `+ - * / ^`, parentheses, and SUM, AVERAGE, MIN, MAX, COUNT, ROUND. Arguments split on
 * `,` or `;` (nl-NL notation). Anything else is `#NAME?`. Not the spec grammar.
 */
export type CellValue = number | string | boolean | null;

export const FORMULA_ERRORS = {
  ref: "#REF!",
  name: "#NAME?",
  value: "#VALUE!",
  div0: "#DIV/0!",
  circ: "#CIRC!",
} as const;

type Token =
  | { kind: "num"; value: number }
  | { kind: "ref"; ref: string; row: number }
  | { kind: "fn"; name: string }
  | { kind: "op"; op: string };

class FormulaError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const num = /^\d+(?:\.\d+)?/.exec(source.slice(i));
    if (num) {
      tokens.push({ kind: "num", value: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    if (ch === "'") {
      const quoted = /^'((?:[^']|'')+)'(\d+)/.exec(source.slice(i));
      if (!quoted) throw new FormulaError(FORMULA_ERRORS.name);
      tokens.push({ kind: "ref", ref: quoted[1]!.replace(/''/g, "'"), row: Number(quoted[2]) });
      i += quoted[0].length;
      continue;
    }
    const word = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(source.slice(i));
    if (word) {
      const text = word[0];
      const after = source.slice(i + text.length);
      if (/^\s*\(/.test(after)) {
        tokens.push({ kind: "fn", name: text.toUpperCase() });
      } else {
        const split = /^(.*?)(\d+)$/u.exec(text);
        if (!split || !split[1]) throw new FormulaError(FORMULA_ERRORS.name);
        tokens.push({ kind: "ref", ref: split[1], row: Number(split[2]) });
      }
      i += text.length;
      continue;
    }
    if ("+-*/^(),;:".includes(ch)) {
      tokens.push({ kind: "op", op: ch === ";" ? "," : ch });
      i += 1;
      continue;
    }
    throw new FormulaError(FORMULA_ERRORS.name);
  }
  return tokens;
}

type Resolve = (ref: string, row: number) => CellValue;

function toNumber(value: CellValue | CellValue[]): number {
  if (Array.isArray(value)) throw new FormulaError(FORMULA_ERRORS.value);
  if (value === null || value === "") return 0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value.startsWith("#")) throw new FormulaError(value);
  const parsed = Number(value);
  if (Number.isNaN(parsed)) throw new FormulaError(FORMULA_ERRORS.value);
  return parsed;
}

function numbersIn(args: (CellValue | CellValue[])[]): number[] {
  const out: number[] = [];
  for (const arg of args) {
    for (const value of Array.isArray(arg) ? arg : [arg]) {
      if (typeof value === "string" && value.startsWith("#")) throw new FormulaError(value);
      if (typeof value === "number") out.push(value);
      else if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value)))
        out.push(Number(value));
    }
  }
  return out;
}

const FUNCTIONS: Record<string, (args: (CellValue | CellValue[])[]) => number> = {
  SUM: (args) => numbersIn(args).reduce((a, b) => a + b, 0),
  AVERAGE: (args) => {
    const nums = numbersIn(args);
    if (nums.length === 0) throw new FormulaError(FORMULA_ERRORS.div0);
    return nums.reduce((a, b) => a + b, 0) / nums.length;
  },
  MIN: (args) => Math.min(...numbersIn(args)),
  MAX: (args) => Math.max(...numbersIn(args)),
  COUNT: (args) => numbersIn(args).length,
  ROUND: (args) => {
    const [value, digits] = args;
    const factor = 10 ** toNumber(digits ?? 0);
    return Math.round(toNumber(value ?? 0) * factor) / factor;
  },
};

class Parser {
  private pos = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly resolve: Resolve,
    private readonly resolveRange: (
      a: Token & { kind: "ref" },
      b: Token & { kind: "ref" },
    ) => CellValue[],
  ) {}

  parse(): CellValue {
    const value = this.expression();
    if (this.pos < this.tokens.length) throw new FormulaError(FORMULA_ERRORS.name);
    return Array.isArray(value) ? FORMULA_ERRORS.value : value;
  }

  private peekOp(...ops: string[]): string | null {
    const token = this.tokens[this.pos];
    return token?.kind === "op" && ops.includes(token.op) ? token.op : null;
  }

  private expression(): CellValue | CellValue[] {
    let left = this.term();
    for (let op = this.peekOp("+", "-"); op; op = this.peekOp("+", "-")) {
      this.pos += 1;
      const right = this.term();
      left = op === "+" ? toNumber(left) + toNumber(right) : toNumber(left) - toNumber(right);
    }
    return left;
  }

  private term(): CellValue | CellValue[] {
    let left = this.power();
    for (let op = this.peekOp("*", "/"); op; op = this.peekOp("*", "/")) {
      this.pos += 1;
      const right = toNumber(this.power());
      if (op === "/" && right === 0) throw new FormulaError(FORMULA_ERRORS.div0);
      left = op === "*" ? toNumber(left) * right : toNumber(left) / right;
    }
    return left;
  }

  private power(): CellValue | CellValue[] {
    let left = this.unary();
    while (this.peekOp("^")) {
      this.pos += 1;
      left = toNumber(left) ** toNumber(this.unary());
    }
    return left;
  }

  private unary(): CellValue | CellValue[] {
    if (this.peekOp("-")) {
      this.pos += 1;
      return -toNumber(this.unary());
    }
    if (this.peekOp("+")) this.pos += 1;
    return this.primary();
  }

  private primary(): CellValue | CellValue[] {
    const token = this.tokens[this.pos];
    if (!token) throw new FormulaError(FORMULA_ERRORS.name);
    this.pos += 1;
    if (token.kind === "num") return token.value;
    if (token.kind === "ref") {
      if (this.peekOp(":")) {
        this.pos += 1;
        const end = this.tokens[this.pos];
        if (end?.kind !== "ref") throw new FormulaError(FORMULA_ERRORS.ref);
        this.pos += 1;
        return this.resolveRange(token, end);
      }
      return this.resolve(token.ref, token.row);
    }
    if (token.kind === "fn") {
      const fn = FUNCTIONS[token.name];
      if (!fn || !this.peekOp("(")) throw new FormulaError(FORMULA_ERRORS.name);
      this.pos += 1;
      const args: (CellValue | CellValue[])[] = [];
      if (!this.peekOp(")")) {
        args.push(this.expression());
        while (this.peekOp(",")) {
          this.pos += 1;
          args.push(this.expression());
        }
      }
      if (!this.peekOp(")")) throw new FormulaError(FORMULA_ERRORS.name);
      this.pos += 1;
      return fn(args);
    }
    if (token.op === "(") {
      const value = this.expression();
      if (!this.peekOp(")")) throw new FormulaError(FORMULA_ERRORS.name);
      this.pos += 1;
      return value;
    }
    throw new FormulaError(FORMULA_ERRORS.name);
  }
}

/** Plain value of a raw cell text that is not a formula. */
export function literalValue(raw: string): CellValue {
  if (raw === "") return null;
  if (raw.startsWith("'")) return raw.slice(1);
  if (raw === "true" || raw === "false") return raw === "true";
  const trimmed = raw.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const percent = /^(-?\d+(?:\.\d+)?)%$/.exec(trimmed);
  if (percent) return Number(percent[1]) / 100;
  return raw;
}

const cache = new WeakMap<Sheet, Map<string, CellValue>>();

/** The value of a data cell, formulas evaluated against the same sheet (memoised per snapshot). */
export function evaluateCell(
  sheet: Sheet,
  row: number,
  col: number,
  visiting = new Set<string>(),
): CellValue {
  const key = `${row}:${col}`;
  let memo = cache.get(sheet);
  if (!memo) {
    memo = new Map();
    cache.set(sheet, memo);
  }
  if (memo.has(key)) return memo.get(key)!;
  const raw = sheet.rows[row - 1]?.[col] ?? "";
  if (!raw.startsWith("=")) return literalValue(raw);
  if (visiting.has(key)) return FORMULA_ERRORS.circ;
  visiting.add(key);

  const resolve: Resolve = (ref, refRow) => {
    const index = findColumnIndex(sheet, ref);
    if (index < 0 || refRow < 1 || refRow > sheet.rows.length)
      throw new FormulaError(FORMULA_ERRORS.ref);
    return evaluateCell(sheet, refRow, index, visiting);
  };
  const resolveRange = (a: Token & { kind: "ref" }, b: Token & { kind: "ref" }) => {
    const c1 = findColumnIndex(sheet, a.ref);
    const c2 = findColumnIndex(sheet, b.ref);
    if (c1 < 0 || c2 < 0) throw new FormulaError(FORMULA_ERRORS.ref);
    const values: CellValue[] = [];
    for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row); r += 1) {
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c += 1) {
        values.push(r >= 1 && r <= sheet.rows.length ? evaluateCell(sheet, r, c, visiting) : null);
      }
    }
    return values;
  };

  let value: CellValue;
  try {
    value = new Parser(tokenize(raw.slice(1)), resolve, resolveRange).parse();
  } catch (error) {
    value = error instanceof FormulaError ? error.code : FORMULA_ERRORS.value;
  }
  visiting.delete(key);
  memo.set(key, value);
  return value;
}
