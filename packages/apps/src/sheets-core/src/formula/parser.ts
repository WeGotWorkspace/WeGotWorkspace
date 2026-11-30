import type { Node } from "./ast";
import { ERROR_LITERALS, tokenize, type Token } from "./tokenize";

const COMPARE = new Set(["=", "<>", "<", ">", "<=", ">="]);
const ADD = new Set(["+", "-"]);
const MUL = new Set(["*", "/"]);

export function parseFormula(src: string): Node {
  const tokens = tokenize(src);
  let index = 0;

  const peek = (): Token | undefined => tokens[index];
  const eat = (): Token => {
    const token = tokens[index];
    if (!token) throw new Error("#SYNTAX");
    index += 1;
    return token;
  };
  const eatOp = (ops: Set<string>): string => {
    const token = eat();
    if (token.t !== "op" || !ops.has(token.v)) throw new Error("#SYNTAX");
    return token.v;
  };

  const parseCompare = (): Node => {
    let left = parseConcat();
    for (;;) {
      const token = peek();
      if (!token || token.t !== "op" || !COMPARE.has(token.v)) break;
      const op = eatOp(COMPARE);
      left = { k: "bin", op, l: left, r: parseConcat() };
    }
    return left;
  };

  // `&` (spec §8.6): looser than + and −, tighter than comparison, as in Excel.
  const parseConcat = (): Node => {
    let left = parseAdd();
    for (;;) {
      const token = peek();
      if (!token || token.t !== "op" || token.v !== "&") break;
      eat();
      left = { k: "bin", op: "&", l: left, r: parseAdd() };
    }
    return left;
  };

  const parseAdd = (): Node => {
    let left = parseMul();
    for (;;) {
      const token = peek();
      if (!token || token.t !== "op" || !ADD.has(token.v)) break;
      const op = eatOp(ADD);
      left = { k: "bin", op, l: left, r: parseMul() };
    }
    return left;
  };

  const parseMul = (): Node => {
    let left = parsePower();
    for (;;) {
      const token = peek();
      if (!token || token.t !== "op" || !MUL.has(token.v)) break;
      const op = eatOp(MUL);
      left = { k: "bin", op, l: left, r: parsePower() };
    }
    return left;
  };

  // Postfix `%` (spec §8.6): `50%` is 0.5, binding tighter than `^`. Modulo is `MOD()`.
  const parsePercent = (): Node => {
    let node = parsePrimary();
    while (peek()?.t === "op" && peek()?.v === "%") {
      eat();
      node = { k: "bin", op: "/", l: node, r: { k: "num", v: 100 } };
    }
    return node;
  };

  // Spec §8.6, as Excel: a sign binds tighter than `^` (`-2^2` is 4), then `%`.
  const parseUnary = (): Node => {
    const token = peek();
    if (token?.t === "op" && (token.v === "-" || token.v === "+")) {
      eat();
      const arg = parseUnary();
      return token.v === "-" ? { k: "unary", op: "-", arg } : arg;
    }
    return parsePercent();
  };

  // `^` is left-associative: `2^3^2` is (2^3)^2 = 64.
  const parsePower = (): Node => {
    let left = parseUnary();
    while (peek()?.t === "op" && peek()?.v === "^") {
      eat();
      left = { k: "bin", op: "^", l: left, r: parseUnary() };
    }
    return left;
  };

  const parsePrimary = (): Node => {
    const token = eat();
    if (token.t === "num") return { k: "num", v: token.v };
    if (token.t === "str") return { k: "str", v: token.v };
    if (token.t === "op" && token.v === "(") {
      const inner = parseCompare();
      const close = eat();
      if (close.t !== "op" || close.v !== ")") throw new Error("#SYNTAX");
      return inner;
    }
    if (token.t === "ident") return parseIdent(token.v, token.quoted === true);
    throw new Error("#SYNTAX");
  };

  /** `sheet!rest` → [sheet, rest]; no sheet → [undefined, ident]. */
  const splitSheet = (ident: string): [string | undefined, string] => {
    const bang = ident.indexOf("!");
    // `#REF!` (a deleted column or sheet) is an error literal, not a sheet prefix.
    return bang < 0 || ident === "#REF!"
      ? [undefined, ident]
      : [ident.slice(0, bang), ident.slice(bang + 1)];
  };

  /**
   * `@prijs` (this row) → the column; a cell (`@prijs3`, `@prijs@r_x`) or a def path after
   * `@` is #SYNTAX. A bare ref never ends in a digit, so `@q1` must be written `@'q1'`.
   */
  const hereColumn = (body: string, quoted: boolean): string => {
    const col = body.slice(1).replaceAll("$", "");
    if (col === "" || col.includes("@") || (!quoted && (col.includes(".") || /\d$/.test(col))))
      throw new Error("#SYNTAX");
    return col;
  };

  const parseIdent = (fullIdent: string, quoted: boolean): Node => {
    if (ERROR_LITERALS.includes(fullIdent)) return { k: "name", path: fullIdent };
    const next = peek();
    const [sheet, rawIdent] =
      next?.t === "op" && next.v === "(" ? [undefined, fullIdent] : splitSheet(fullIdent);
    const ident = next?.t === "op" && next.v === "(" ? rawIdent : rawIdent.replaceAll("$", "");
    if (next?.t === "op" && next.v === "(") {
      eat();
      const args: Node[] = [];
      // An argument left out between commas (`XLOOKUP(a, b, c, , -1)`) is `empty`.
      const isSep = () => peek()?.t === "op" && (peek()?.v === "," || peek()?.v === ")");
      const parseArg = (): Node => (isSep() ? { k: "empty" } : parseCompare());
      if (!(peek()?.t === "op" && peek()?.v === ")")) {
        args.push(parseArg());
        while (peek()?.t === "op" && peek()?.v === ",") {
          eat();
          args.push(parseArg());
        }
      }
      const close = eat();
      if (close.t !== "op" || close.v !== ")") throw new Error("#SYNTAX");
      return { k: "call", fn: ident.toUpperCase(), args };
    }
    if (rawIdent.startsWith("@")) {
      const col = hereColumn(rawIdent, quoted);
      if (peek()?.t === "op" && peek()?.v === ":") {
        eat();
        // `@jan:@dec`: the same row, across columns.
        const right = eat();
        if (right.t !== "ident") throw new Error("#SYNTAX");
        const [rightSheet, rightBody] = splitSheet(right.v);
        if (rightSheet !== undefined && rightSheet !== sheet) throw new Error("#REF");
        if (!rightBody.startsWith("@")) throw new Error("#SYNTAX");
        const colRight = hereColumn(rightBody, right.quoted === true);
        const range: Node = { k: "range", col, from: "@", to: "@" };
        if (colRight !== col) range.col2 = colRight;
        if (sheet !== undefined) range.sheet = sheet;
        return range;
      }
      return sheet === undefined ? { k: "this", col } : { k: "this", col, sheet };
    }
    if (ident.includes("@")) {
      const at = ident.indexOf("@");
      const col = ident.slice(0, at);
      const row = ident.slice(at + 1);
      if (peek()?.t === "op" && peek()?.v === ":") {
        eat();
        const right = eat();
        if (right.t !== "ident" || !right.v.includes("@")) throw new Error("#REF");
        const [rightSheet, rightBody] = splitSheet(right.v);
        // A range stays on one sheet: `p!a1:p!a9` or `p!a1:a9`.
        if (rightSheet !== undefined && rightSheet !== sheet) throw new Error("#REF");
        const rightV = rightBody.replaceAll("$", "");
        const atRight = rightV.indexOf("@");
        const colRight = rightV.slice(0, atRight);
        const rowRight = rightV.slice(atRight + 1);
        const range: Node = { k: "range", col, from: row, to: rowRight };
        if (col !== colRight) range.col2 = colRight;
        if (sheet !== undefined) range.sheet = sheet;
        return range;
      }
      return sheet === undefined ? { k: "ref", col, row } : { k: "ref", col, row, sheet };
    }
    if (peek()?.t === "op" && peek()?.v === ":") {
      // `prijs:prijs` (a reader still accepts it) or `jan:dec`: whole columns, data rows only.
      eat();
      const right = eat();
      if (right.t !== "ident") throw new Error("#SYNTAX");
      const [rightSheet, rightBody] = splitSheet(right.v);
      if (rightSheet !== undefined && rightSheet !== sheet) throw new Error("#REF");
      const colRight = rightBody.replaceAll("$", "");
      if (colRight.includes("@") || ident.includes(".") || colRight.includes("."))
        throw new Error("#REF");
      const range: Node = { k: "range", col: ident, from: "*", to: "*" };
      if (colRight !== ident) range.col2 = colRight;
      if (sheet !== undefined) range.sheet = sheet;
      return range;
    }
    // `producten!prijs`: the whole column of another sheet (a def is never sheet-qualified).
    if (sheet !== undefined) {
      if (ident.includes(".")) throw new Error("#SYNTAX");
      return { k: "range", col: ident, from: "*", to: "*", sheet };
    }
    return { k: "name", path: ident };
  };

  const node = parseCompare();
  if (index !== tokens.length) throw new Error("#SYNTAX");
  return node;
}
