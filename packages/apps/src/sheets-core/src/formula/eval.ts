import * as formulajs from "@formulajs/formulajs";
import type { Node } from "./ast";
import {
  OWN_FUNCTIONS,
  dateSerial,
  formulaValue,
  ownText,
  prepareArgs,
  serialText,
} from "./functions";

export type CellError =
  "#SYNTAX" | "#REF" | "#NAME" | "#CYCLE" | "#VALUE" | "#DIV/0" | "#N/A" | "#NUM";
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

/**
 * The id of the column names row (YCSV §7.1: row 0) in a ref: `prijs@header`, file form `prijs0`.
 * It is no data row: it is in no row order. Its cell is the column's name, which is its ref.
 */
export const HEADER_ROW = "header";

function cellAt(scope: SheetScope, col: string, row: string): Value {
  if (row === HEADER_ROW) return scope.isColumn(col) ? col : "#REF";
  return scope.cell(col, row);
}

function scopeOf(ctx: EvalCtx, sheet: string | undefined): SheetScope | null {
  if (sheet === undefined) return ctx;
  return ctx.sheet?.(sheet) ?? null;
}

/** Columns covered by a range, left to right; null when an edge column is unknown. */
export function columnsBetween(
  colOrder: readonly string[] | undefined,
  col: string,
  col2?: string,
): string[] | null {
  if (!col2 || col2 === col) return [col];
  if (!colOrder) return null;
  const a = colOrder.indexOf(col);
  const b = colOrder.indexOf(col2);
  if (a < 0 || b < 0) return null;
  return colOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
}

const ERRORS = new Set<string>([
  "#SYNTAX",
  "#REF",
  "#NAME",
  "#CYCLE",
  "#VALUE",
  "#DIV/0",
  "#N/A",
  "#NUM",
]);

/** An error as Excel writes it (`#N/A`, `#DIV/0!`) → ours; formulajs returns these. */
const FROM_EXCEL: Record<string, CellError> = {
  "#N/A": "#N/A",
  "#NUM!": "#NUM",
  "#DIV/0!": "#DIV/0",
  "#VALUE!": "#VALUE",
  "#NAME?": "#NAME",
  "#REF!": "#REF",
};

export const excelError = (text: string): CellError => FROM_EXCEL[text] ?? "#VALUE";

export function isCellError(value: unknown): value is CellError {
  return typeof value === "string" && ERRORS.has(value);
}

type Result = Value | Value[];

/**
 * Columns of a range that spans more than one, so a table function gets rows of cells
 * (`VLOOKUP("fruit", id:korting, 3)`) where one column stays a flat list.
 */
const rangeWidth = new WeakMap<Value[], number>();

function asArgument(value: Result): unknown {
  if (!Array.isArray(value)) return value;
  const width = rangeWidth.get(value);
  if (!width || width < 2) return value;
  const rows: Value[][] = [];
  for (let i = 0; i < value.length; i += width) rows.push(value.slice(i, i + width));
  return rows;
}

/** The row of `scope` at the place of the formula's own row (its own row on its own sheet). */
function hereRow(ctx: EvalCtx, scope: SheetScope): string | undefined {
  if (scope === ctx) return ctx.currentRow;
  const index = ctx.rowIndex.get(ctx.currentRow);
  return index === undefined ? undefined : scope.rowOrder[index];
}

function rowsBetween(
  rowOrder: string[],
  rowIndex: ReadonlyMap<string, number>,
  from: string,
  to: string,
  here?: string,
): string[] | null {
  // `*`: every data row (a whole column). `@`: the formula's own row (`@jan:@dec`).
  if (from === "*" && to === "*") return rowOrder;
  if (from === "@" && to === "@") return here === undefined ? null : [here];
  // The names row sits right before the first data row.
  const start = from === HEADER_ROW ? -1 : rowIndex.get(from);
  const end = to === HEADER_ROW ? -1 : rowIndex.get(to);
  if (start === undefined || end === undefined) return null;
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  const rows = rowOrder.slice(Math.max(lo, 0), hi + 1);
  return lo < 0 ? [HEADER_ROW, ...rows] : rows;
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

/**
 * `=` as Excel: text case-insensitive (`"a"="A"`, spec §8.6), a blank equals 0, FALSE and
 * "", and values of different types (5 and "5", TRUE and "TRUE") differ.
 */
function equal(left: Value, right: Value): boolean {
  if (left === "" || right === "") {
    const other = left === "" ? right : left;
    return other === "" || other === 0 || other === false;
  }
  if (typeof left === "string" && typeof right === "string")
    return left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0;
  return left === right;
}

function compare(op: string, left: Value, right: Value): Value {
  if (op === "=" || op === "<>") {
    const same = equal(left, right);
    return op === "=" ? same : !same;
  }
  if (
    typeof left === "string" &&
    typeof right === "string" &&
    !isCellError(left) &&
    !isCellError(right)
  ) {
    const order = left.localeCompare(right, undefined, { sensitivity: "accent" });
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
  if (op === "/" && rn === 0) return "#DIV/0";
  if (op === "+") return ln + rn;
  if (op === "-") return ln - rn;
  if (op === "*") return ln * rn;
  if (op === "/") return ln / rn;
  return ln ** rn;
}

/**
 * The formulajs functions a formula may call. Left out: the ones that build an array
 * (MUNIT, MMULT, SEQUENCE-like). A cell holds one value, so they only ever gave #VALUE,
 * after building an array as large as their arguments asked (`MUNIT(40000)`).
 */
export const FORMULAJS_FUNCTIONS: ReadonlySet<string> = new Set(
  `
  ABS ACCRINT ACOS ACOSH ACOT ACOTH AGGREGATE AND ARABIC ASIN ASINH ATAN ATAN2 ATANH
  AVEDEV AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS BASE BESSELI BESSELJ BESSELK BESSELY
  BETADIST BETAINV BIN2DEC BIN2HEX BIN2OCT BINOMDIST BITAND BITLSHIFT BITOR BITRSHIFT
  BITXOR CEILING CEILINGMATH CEILINGPRECISE CHAR CHIDIST CHIDISTRT CHIINV CHIINVRT CHITEST
  CHOOSE CLEAN CODE COLUMN COLUMNS COMBIN COMBINA COMPLEX CONCAT CONCATENATE CONVERT
  CORREL COS COSH COT COTH COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS COUPDAYS COVAR
  COVARIANCEP COVARIANCES CRITBINOM CSC CSCH CUMIPMT CUMPRINC DATE DATEDIF DATEVALUE
  DAVERAGE DAY DAYS DAYS360 DB DCOUNT DCOUNTA DDB DEC2BIN DEC2HEX DEC2OCT DECIMAL DEGREES
  DELTA DEVSQ DGET DISC DMAX DMIN DOLLAR DOLLARDE DOLLARFR DPRODUCT DSTDEV DSTDEVP DSUM
  DVAR DVARP EDATE EFFECT EOMONTH ERF ERFC EVEN EXACT EXP EXPONDIST FACT FACTDOUBLE FALSE
  FDIST FDISTRT FIND FINV FINVRT FISHER FISHERINV FIXED FLOOR FLOORMATH FLOORPRECISE
  FORECAST FTEST FV FVSCHEDULE GAMMA GAMMADIST GAMMAINV GAMMALN GAMMALNPRECISE GAUSS GCD
  GEOMEAN GESTEP HARMEAN HEX2BIN HEX2DEC HEX2OCT HLOOKUP HOUR HYPGEOMDIST IF IFERROR IFNA
  IFS IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCSC IMCSCH IMDIV IMEXP
  IMLN IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMSUB
  IMSUM IMTAN INDEX INT INTERCEPT IPMT IRR ISBLANK ISERR ISERROR ISEVEN ISLOGICAL ISNA
  ISNONTEXT ISNUMBER ISODD ISOWEEKNUM ISPMT ISTEXT KURT LARGE LCM LEFT LEN LN LOG LOG10
  LOGINV LOGNORMDIST LOGNORMINV LOOKUP LOWER MATCH MAX MAXA MAXIFS MEDIAN MID MIN MINA
  MINIFS MINUTE MIRR MOD MODESNGL MONTH MROUND MULTINOMIAL N NA NEGBINOMDIST NETWORKDAYS
  NETWORKDAYSINTL NOMINAL NORMDIST NORMINV NORMSDIST NORMSINV NOT NOW NPER NPV NUMBERVALUE
  OCT2BIN OCT2DEC OCT2HEX ODD OR PDURATION PEARSON PERCENTILEEXC PERCENTILEINC
  PERCENTRANKEXC PERCENTRANKINC PERMUT PERMUTATIONA PHI PI PMT POISSONDIST POWER PPMT
  PRICEDISC PROB PRODUCT PROPER PV QUARTILEEXC QUARTILEINC QUOTIENT RADIANS RAND
  RANDBETWEEN RANKAVG RANKEQ RATE REPLACE REPT RIGHT ROMAN ROUND ROUNDDOWN ROUNDUP ROW
  ROWS RRI RSQ SEARCH SEC SECH SECOND SERIESSUM SIGN SIN SINH SKEW SKEWP SLN SLOPE SMALL
  SQRT SQRTPI STANDARDIZE STDEVA STDEVP STDEVPA STDEVS STEYX SUBSTITUTE SUBTOTAL SUM SUMIF
  SUMIFS SUMPRODUCT SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 SWITCH SYD T TAN TANH TBILLEQ
  TBILLPRICE TBILLYIELD TDIST TDISTRT TEXT TEXTJOIN TIME TIMEVALUE TINV TODAY TRIM
  TRIMMEAN TRUE TRUNC TTEST TYPE UNICHAR UNICODE UPPER VALUE VARA VARP VARPA VARS VLOOKUP
  WEEKDAY WEEKNUM WEIBULLDIST WORKDAY WORKDAYINTL XIRR XNPV XOR YEAR YEARFRAC ZTEST
`
    .trim()
    .split(/\s+/),
);

const functions = formulajs as unknown as Record<string, (...args: unknown[]) => unknown>;

/**
 * The longest text a formula makes: Excel's own cell limit, so a formula that works in
 * Excel still works here, while `REPT("x",500000000)` is #VALUE instead of 500 MB per peer.
 */
export const MAX_FORMULA_TEXT = 32_767;
/** Loop-driven arguments (WORKDAY days, CRITBINOM trials, BESSEL order) above this are #VALUE. */
const MAX_STEPS = 1_000_000;

const asNumber = (value: unknown): number =>
  typeof value === "number" ? value : typeof value === "boolean" ? +value : Number(value);

/** Whether a left-out or small enough argument. */
const atMost = (value: unknown, max: number): boolean =>
  value === undefined || value === "" || Math.abs(asNumber(value)) <= max;

/** Text length of an argument, ranges summed. */
function textLength(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + textLength(item), 0);
  return value === undefined || value === null ? 0 : String(value).length;
}

function itemCount(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + itemCount(item), 0);
  return 1;
}

function substitutedLength([text, old, next, instance]: unknown[]): number {
  const source = String(text ?? "");
  const find = String(old ?? "");
  const replacement = String(next ?? "");
  if (find === "") return source.length;
  if (instance !== undefined) return source.length + replacement.length;
  let count = 0;
  for (let at = source.indexOf(find); at >= 0; at = source.indexOf(find, at + find.length))
    count += 1;
  return source.length + count * (replacement.length - find.length);
}

/** Size checks run before the function, so it never builds what it would refuse. */
const FITS: Record<string, (args: unknown[]) => boolean> = {
  REPT: ([text, times]) => textLength(text) * asNumber(times) <= MAX_FORMULA_TEXT,
  BASE: (args) => atMost(args[2], MAX_FORMULA_TEXT),
  // Excel's own ranges: ROMAN up to 3999, at most 10 places.
  ROMAN: ([number]) => atMost(number, 3999),
  ...Object.fromEntries(
    [
      "DEC2BIN",
      "DEC2HEX",
      "DEC2OCT",
      "BIN2HEX",
      "BIN2OCT",
      "HEX2BIN",
      "HEX2OCT",
      "OCT2BIN",
      "OCT2HEX",
    ].map((fn) => [fn, (args: unknown[]) => atMost(args[1], 10)]),
  ),
  SUBSTITUTE: (args) => substitutedLength(args) <= MAX_FORMULA_TEXT,
  CONCAT: (args) => textLength(args) <= MAX_FORMULA_TEXT,
  CONCATENATE: (args) => textLength(args) <= MAX_FORMULA_TEXT,
  TEXTJOIN: ([delimiter, , ...items]) =>
    textLength(items) + textLength(delimiter) * itemCount(items) <= MAX_FORMULA_TEXT,
  WORKDAY: (args) => atMost(args[1], MAX_STEPS),
  WORKDAYINTL: (args) => atMost(args[1], MAX_STEPS),
  CRITBINOM: (args) => atMost(args[0], MAX_STEPS),
  POISSONDIST: (args) => atMost(args[0], MAX_STEPS),
  NEGBINOMDIST: (args) => atMost(args[0], MAX_STEPS),
  ...Object.fromEntries(
    ["BESSELI", "BESSELJ", "BESSELK", "BESSELY"].map((fn) => [
      fn,
      (args: unknown[]) => atMost(args[1], MAX_STEPS),
    ]),
  ),
};

function callFunction(fn: string, args: unknown[]): Value {
  const own = OWN_FUNCTIONS[fn];
  if (own) return own(args) ?? "#VALUE";
  if (fn === "TEXT") {
    const text = ownText(args);
    if (text !== undefined) return text;
  }
  const impl = FORMULAJS_FUNCTIONS.has(fn) ? functions[fn] : undefined;
  if (typeof impl !== "function") return "#NAME";
  if (FITS[fn]?.(args) === false) return "#VALUE";
  try {
    const result = impl(...prepareArgs(fn, args));
    if (typeof result === "string" && result.length > MAX_FORMULA_TEXT) return "#VALUE";
    if (result === undefined || (typeof result === "number" && Number.isNaN(result)))
      return "#VALUE";
    if (result instanceof Error) return excelError(result.message);
    if (result instanceof Date) {
      if (Number.isNaN(result.getTime())) return "#VALUE";
      return dateSerial(result, fn === "NOW");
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
      return formulaValue(cellAt(scope, node.col, node.row));
    }
    case "this": {
      const scope = scopeOf(ctx, node.sheet);
      if (!scope || !scope.isColumn(node.col)) return "#REF";
      const row = hereRow(ctx, scope);
      return row === undefined ? "#REF" : formulaValue(scope.cell(node.col, row));
    }
    case "name":
      if (node.path.startsWith("#")) return excelError(node.path);
      if (node.sheet !== undefined) return "#REF";
      // A bare column is the whole column (data rows): fine inside SUM, #VALUE where one
      // value is expected (`=prijs`; this row is `@prijs`).
      if (!node.path.includes(".") && ctx.isColumn(node.path))
        return evalAny({ k: "range", col: node.path, from: "*", to: "*" }, ctx);
      return ctx.def(node.path) ?? "#NAME";
    case "range": {
      const scope = scopeOf(ctx, node.sheet);
      if (!scope) return "#REF";
      const here = node.from === "@" ? hereRow(ctx, scope) : undefined;
      const rows = rowsBetween(scope.rowOrder, scope.rowIndex, node.from, node.to, here);
      const cols = columnsBetween(scope.colOrder, node.col, node.col2);
      if (!rows || !cols) return "#REF";
      if ((node.from === "*" || node.from === "@") && !cols.every((col) => scope.isColumn(col)))
        return "#REF";
      const values: Value[] = [];
      for (const rowId of rows) {
        for (const col of cols) {
          const value = cellAt(scope, col, rowId);
          if (isCellError(value)) return value;
          values.push(formulaValue(value));
        }
      }
      if (cols.length > 1) rangeWidth.set(values, cols.length);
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
      if (node.op === "&") {
        const a = concatText(left);
        const b = concatText(right);
        return a.length + b.length > MAX_FORMULA_TEXT ? "#VALUE" : a + b;
      }
      if ("+-*/^".includes(node.op)) return arithmetic(node.op, left, right);
      return compare(node.op, left, right);
    }
    case "call":
      return evalCall(node.fn, node.args, ctx);
    default:
      return "#SYNTAX";
  }
}

/** One value for an argument: a range or a left-out argument is not one. */
function single(node: Node | undefined, ctx: EvalCtx): Value {
  if (!node || node.k === "empty") return "";
  const value = evalAny(node, ctx);
  return Array.isArray(value) ? "#VALUE" : value;
}

/** The error checks: they see an error instead of passing it on. */
function evalErrorCheck(fn: string, args: Node[], ctx: EvalCtx): Value | undefined {
  if (!["IFERROR", "IFNA", "ISERROR", "ISERR", "ISNA"].includes(fn)) return undefined;
  if (!args[0]) return "#VALUE";
  const value = single(args[0], ctx);
  const caught = fn.endsWith("NA") ? value === "#N/A" : isCellError(value);
  if (fn === "ISERR") return isCellError(value) && value !== "#N/A";
  if (fn.startsWith("IS")) return caught;
  if (!caught) return value;
  // A left-out fallback (`IFERROR(x,)`) is 0, as in Excel.
  return args[1]?.k === "empty" ? 0 : single(args[1], ctx);
}

function evalCall(fn: string, args: Node[], ctx: EvalCtx): Value {
  if (fn === "IF") {
    const cond = args[0] ? evalAny(args[0], ctx) : "#VALUE";
    if (Array.isArray(cond)) return "#VALUE";
    if (isCellError(cond)) return cond;
    const branch = isTruthy(cond) ? args[1] : args[2];
    if (!branch) return false;
    // A left-out branch (`IF(x,,1)`) is 0, as in Excel.
    if (branch.k === "empty") return 0;
    const chosen = evalAny(branch, ctx);
    if (Array.isArray(chosen)) return "#VALUE";
    return chosen;
  }

  const checked = evalErrorCheck(fn, args, ctx);
  if (checked !== undefined) return checked;

  const evaluated: unknown[] = [];
  for (const arg of args) {
    // A left-out argument takes the function's default.
    if (arg.k === "empty") {
      evaluated.push(undefined);
      continue;
    }
    const value = evalAny(arg, ctx);
    if (!Array.isArray(value) && isCellError(value)) return value;
    evaluated.push(asArgument(value));
  }
  return callFunction(fn, evaluated);
}

/** A value as `&` joins it: TRUE/FALSE in capitals, numbers as written, empty as "". */
function concatText(value: Value): string {
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

/** Functions whose result is a date (formulajs hands back a `Date`). */
const DATE_FNS = new Set(["DATE", "TODAY", "NOW", "EDATE", "EOMONTH", "WORKDAY", "DATEVALUE"]);
/** Functions that hand back one of their arguments: a date when that argument is one. */
const PICK_FNS = new Set(["MIN", "MAX", "MEDIAN", "IF", "IFERROR", "IFNA", "IFS", "CHOOSE"]);

const isDateText = (value: Value): boolean =>
  typeof value === "string" && typeof formulaValue(value) === "number";

/** The first filled cell of a range, as stored. */
function firstOfRange(node: Extract<Node, { k: "range" }>, ctx: EvalCtx): Value | undefined {
  const scope = scopeOf(ctx, node.sheet);
  if (!scope) return undefined;
  const here = node.from === "@" ? hereRow(ctx, scope) : undefined;
  const rows = rowsBetween(scope.rowOrder, scope.rowIndex, node.from, node.to, here) ?? [];
  const cols = columnsBetween(scope.colOrder, node.col, node.col2) ?? [];
  for (const row of rows)
    for (const col of cols) {
      const value = cellAt(scope, col, row);
      if (value !== "") return value;
    }
  return undefined;
}

/**
 * Whether a formula's result is a date, as Excel would format it: a date function, a date
 * cell, a date plus or minus days, or MIN/MAX/IF… of dates. A date minus a date is days.
 */
function isDateExpr(node: Node, ctx: EvalCtx): boolean {
  switch (node.k) {
    case "ref":
    case "this": {
      const scope = scopeOf(ctx, node.sheet);
      if (!scope) return false;
      const row = node.k === "ref" ? node.row : hereRow(ctx, scope);
      return row !== undefined && isDateText(cellAt(scope, node.col, row));
    }
    case "range": {
      const first = firstOfRange(node, ctx);
      return first !== undefined && isDateText(first);
    }
    case "name":
      if (!node.path.includes(".") && ctx.isColumn(node.path))
        return isDateExpr({ k: "range", col: node.path, from: "*", to: "*" }, ctx);
      return false;
    case "call":
      if (DATE_FNS.has(node.fn)) return true;
      if (node.fn === "XLOOKUP" && node.args[2]) return isDateExpr(node.args[2], ctx);
      if (node.fn === "INDEX" && node.args[0]) return isDateExpr(node.args[0], ctx);
      if (!PICK_FNS.has(node.fn)) return false;
      // IF's condition never makes the result a date.
      return (node.fn === "IF" ? node.args.slice(1) : node.args).some((arg) =>
        isDateExpr(arg, ctx),
      );
    case "bin":
      if (node.op === "+") return isDateExpr(node.l, ctx) !== isDateExpr(node.r, ctx);
      if (node.op === "-") return isDateExpr(node.l, ctx) && !isDateExpr(node.r, ctx);
      return false;
    default:
      return false;
  }
}

export function evalNode(node: Node, ctx: EvalCtx): Value {
  const value = evalAny(node, ctx);
  if (Array.isArray(value)) return "#VALUE";
  // Dates count as serials inside the formula (§7.6); a date result is kept as ISO text,
  // like a typed date cell.
  if (typeof value === "number" && Number.isFinite(value) && isDateExpr(node, ctx))
    return serialText(value);
  return value;
}
