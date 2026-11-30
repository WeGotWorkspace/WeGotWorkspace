import type { Node } from "../formula/ast";
import { parseFormula } from "../formula/parser";
import { ERROR_LITERALS } from "../formula/tokenize";
import { FUNCTION_NAMES, isFunction, signatureOf, type FnSig } from "./functions";
import type { Range } from "./selection";

/**
 * Formula editing helpers. Everything works on the file form the user types
 * (`=aantal3*prijs`), never on row ids, and tolerates half-typed input.
 */

/** Token colours; the same colour outlines the range on the grid. */
// Brand blue is the selection colour, so formula refs start elsewhere.
export const REF_COLORS = [
  "#7048e8",
  "#d6336c",
  "#2b8a3e",
  "#e8590c",
  "#0c8599",
  "#a61e4d",
  "#5c940d",
  "#1c7ed6",
];

export type Segment =
  | { kind: "ref"; text: string; start: number; end: number; color: number; target: Range | null }
  | {
      kind: "fn" | "name" | "num" | "str" | "op" | "ws" | "err" | "text";
      text: string;
      start: number;
      end: number;
    };

/**
 * Resolves one ident (`@prijs`, `prijs3`, `$prijs$3`, `C3`) to a cell, or a whole column
 * (`prijs`: rows `r`…`r2`); null when it is not a ref.
 */
export type RefResolver = (ident: string) => { r: number; c: number; r2?: number } | null;

const IDENT = /@?\$?(?:'(?:[^']|'')*'?|[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ.]*)(?:\$?\d+)?/y;

function lex(src: string): {
  kind: "ident" | "num" | "str" | "op" | "ws" | "err" | "other";
  text: string;
  start: number;
}[] {
  const out: {
    kind: "ident" | "num" | "str" | "op" | "ws" | "err" | "other";
    text: string;
    start: number;
  }[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i] ?? "";
    const start = i;
    if (/\s/.test(ch)) {
      while (i < src.length && /\s/.test(src[i] ?? "")) i += 1;
      out.push({ kind: "ws", text: src.slice(start, i), start });
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < src.length) {
        if (src[i] === '"' && src[i + 1] === '"') i += 2;
        else if (src[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      out.push({ kind: "str", text: src.slice(start, i), start });
      continue;
    }
    const errorLiteral = ERROR_LITERALS.find((lit) => src.startsWith(lit, i));
    if (errorLiteral) {
      i += errorLiteral.length;
      out.push({ kind: "err", text: errorLiteral, start });
      continue;
    }
    const num = /\d+(\.\d+)?|\.\d+/y;
    num.lastIndex = i;
    const n = num.exec(src);
    if (n && n.index === i) {
      i += n[0].length;
      out.push({ kind: "num", text: n[0], start });
      continue;
    }
    IDENT.lastIndex = i;
    const id = IDENT.exec(src);
    if (id && id.index === i && !/^@?\$?$/.test(id[0])) {
      i += id[0].length;
      out.push({ kind: "ident", text: id[0], start });
      continue;
    }
    i += 1;
    out.push({ kind: "+-*/^%=<>:,()&".includes(ch) ? "op" : "other", text: ch, start });
  }
  return out;
}

function rangeOf(
  a: { r: number; c: number; r2?: number },
  b: { r: number; c: number; r2?: number },
): Range {
  return {
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r2 ?? a.r, b.r2 ?? b.r),
    c2: Math.max(a.c, b.c),
  };
}

/** Splits a draft into coloured segments; refs to the same cells share a colour. */
export function segments(draft: string, resolve: RefResolver): Segment[] {
  if (!draft.startsWith("=")) return [{ kind: "text", text: draft, start: 0, end: draft.length }];
  const tokens = lex(draft.slice(1)).map((t) => ({ ...t, start: t.start + 1 }));
  const out: Segment[] = [{ kind: "op", text: "=", start: 0, end: 1 }];
  const colorOf = new Map<string, number>();
  const colorFor = (key: string) => {
    if (!colorOf.has(key)) colorOf.set(key, colorOf.size % REF_COLORS.length);
    return colorOf.get(key) ?? 0;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!t) continue;
    const end = t.start + t.text.length;
    if (t.kind !== "ident") {
      out.push({ kind: t.kind === "other" ? "text" : t.kind, text: t.text, start: t.start, end });
      continue;
    }
    // Another sheet's cell or range: `sheet1!B3`, `kosten!prijs1:prijs4`. It is not on
    // this grid, so it is coloured as a ref but nothing here lights up.
    if (tokens[i + 1]?.text === "!" && tokens[i + 2]?.kind === "ident") {
      let j = i + 2;
      if (tokens[j + 1]?.text === ":" && tokens[j + 2]?.kind === "ident") j += 2;
      const last = tokens[j] as (typeof tokens)[number];
      const refEnd = last.start + last.text.length;
      const text = draft.slice(t.start, refEnd);
      out.push({
        kind: "ref",
        text,
        start: t.start,
        end: refEnd,
        color: colorFor(text.replaceAll("$", "").toLowerCase()),
        target: null,
      });
      i = j;
      continue;
    }
    const nextNonWs = tokens.slice(i + 1).find((x) => x.kind !== "ws");
    if (nextNonWs?.text === "(") {
      out.push({ kind: isFunction(t.text) ? "fn" : "err", text: t.text, start: t.start, end });
      continue;
    }
    const a = resolve(t.text);
    if (!a) {
      out.push({ kind: "name", text: t.text, start: t.start, end });
      continue;
    }
    // A range is ident ":" ident.
    const colon = tokens[i + 1];
    const right = tokens[i + 2];
    if (colon?.text === ":" && right?.kind === "ident") {
      const b = resolve(right.text);
      if (b) {
        const text = draft.slice(t.start, right.start + right.text.length);
        const target = rangeOf(a, b);
        out.push({
          kind: "ref",
          text,
          start: t.start,
          end: right.start + right.text.length,
          color: colorFor(text.replaceAll("$", "").toLowerCase()),
          target,
        });
        i += 2;
        continue;
      }
    }
    out.push({
      kind: "ref",
      text: t.text,
      start: t.start,
      end,
      color: colorFor(t.text.replaceAll("$", "").toLowerCase()),
      target: rangeOf(a, a),
    });
  }
  return out;
}

export function refHighlights(segs: Segment[]): { range: Range; color: number }[] {
  const out: { range: Range; color: number }[] = [];
  for (const seg of segs) {
    if (seg.kind !== "ref" || !seg.target) continue;
    // The column names row (-1) has no cell box: only the data rows of a range light up.
    const range = { ...seg.target, r1: Math.max(0, seg.target.r1) };
    if (range.r2 >= 0) out.push({ range, color: seg.color });
  }
  return out;
}

/**
 * Whether a click or arrow key should insert a reference rather than leave the
 * editor: the caret sits where an operand is expected (after `=`, an operator, `(`
 * or `,`), or right after a reference that pointing just inserted.
 */
export function wantsRef(draft: string, caret: number, pickedLen: number): boolean {
  if (!draft.startsWith("=")) return false;
  if (pickedLen > 0) return true;
  const before = draft.slice(0, caret).trimEnd();
  return /[=+\-*/^&,(:<>]$/.test(before);
}

/**
 * `@` + a file-form column ref (`colRef` already quotes refs that are not bare). A bare ref
 * never ends in a digit after `@` (`@prijs3` would read as a cell), so `@'q1'`.
 */
export function hereText(fileRef: string): string {
  return fileRef.startsWith("'") || !/\d$/.test(fileRef) ? `@${fileRef}` : `@'${fileRef}'`;
}

/**
 * File-form text for a picked cell or range. A pick on the edited row is this row:
 * `@prijs`, and `@jan:@dec` across columns. Other rows keep their number.
 */
export function refText(range: Range, editRow: number, colRef: (c: number) => string): string {
  const cell = (r: number, c: number) => `${colRef(c)}${r + 1}`;
  const sameRow = range.r1 === editRow && range.r2 === editRow;
  if (range.r1 === range.r2 && range.c1 === range.c2) {
    return sameRow ? hereText(colRef(range.c1)) : cell(range.r1, range.c1);
  }
  if (sameRow) return `${hereText(colRef(range.c1))}:${hereText(colRef(range.c2))}`;
  return `${cell(range.r1, range.c1)}:${cell(range.r2, range.c2)}`;
}

/**
 * A bare column where one value is expected (`=prijs*2`): the whole column there is
 * #VALUE, and the user most likely meant this row. Returns that column ref, or null.
 * Function arguments may take a whole column (`SUM(prijs)`), except IF's.
 */
export function wholeColumnWhereValue(
  draft: string,
  isColumn: (ref: string) => boolean,
): string | null {
  if (!draft.startsWith("=")) return null;
  let ast: Node;
  try {
    ast = parseFormula(draft.slice(1));
  } catch {
    return null;
  }
  const walk = (node: Node, single: boolean): string | null => {
    switch (node.k) {
      case "name":
        return single && !node.path.includes(".") && isColumn(node.path) ? node.path : null;
      case "unary":
        return walk(node.arg, true);
      case "bin":
        return walk(node.l, true) ?? walk(node.r, true);
      case "call":
        for (const arg of node.args) {
          const found = walk(arg, node.fn === "IF");
          if (found) return found;
        }
        return null;
      default:
        return null;
    }
  };
  return walk(ast, true);
}

export function insertAt(
  draft: string,
  caret: number,
  replaceLen: number,
  text: string,
): { draft: string; caret: number } {
  const before = draft.slice(0, caret - replaceLen);
  const after = draft.slice(caret);
  return { draft: before + text + after, caret: before.length + text.length };
}

export type Suggestion = {
  kind: "fn" | "col" | "def" | "value";
  label: string;
  insert: string;
  detail: string;
};

/**
 * A column's allowed values (validate.list) while typing a plain value: the ones that start
 * with the draft first, then the ones that contain it. `all` (the cell's dropdown, ⌥↓) lists
 * every value. An empty draft shows them all, passively: Enter still saves the empty cell.
 */
export function valueSuggestions(
  draft: string,
  values: readonly string[],
  all = false,
): Suggestions | null {
  if (draft.startsWith("=")) return null;
  const lower = draft.trim().toLowerCase();
  const unique = [...new Set(values)];
  const items = (
    all || !lower
      ? unique
      : [
          ...unique.filter((v) => v.toLowerCase().startsWith(lower)),
          ...unique.filter(
            (v) => !v.toLowerCase().startsWith(lower) && v.toLowerCase().includes(lower),
          ),
        ]
  )
    .slice(0, 100)
    .map((value) => ({ kind: "value" as const, label: value, insert: value, detail: "" }));
  if (!all && items.length === 1 && items[0]?.insert === draft) return null;
  return items.length ? { token: draft, items, passive: !all && !lower } : null;
}

/** The identifier being typed just before the caret, if any. */
export function tokenBeforeCaret(draft: string, caret: number): string | null {
  if (!draft.startsWith("=")) return null;
  const before = draft.slice(0, caret);
  // Not inside a string.
  if ((before.match(/"/g) ?? []).length % 2 === 1) return null;
  const m = /[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ.]*$/.exec(before);
  if (!m) return null;
  // A ref with a row number (prijs3) is finished, nothing to complete.
  if (/\d$/.test(m[0])) return null;
  return m[0];
}

/** Functions offered before anything is typed (typing a letter searches all of them). */
const COMMON_FUNCTIONS = [
  "SUM",
  "AVERAGE",
  "COUNT",
  "MIN",
  "MAX",
  "IF",
  "ROUND",
  "SUMIF",
  "COUNTIF",
  "VLOOKUP",
  "CONCATENATE",
  "TODAY",
];

/** The caret waits for an operand: right after `=`, `(`, `,`, `;` or an operator. */
export function operandExpected(draft: string, caret: number): boolean {
  if (!draft.startsWith("=")) return false;
  const before = draft.slice(0, caret);
  if ((before.match(/"/g) ?? []).length % 2 === 1) return false;
  return /[=(,;+\-*/^&<>]\s*$/.test(before);
}

export type Suggestions = {
  token: string;
  items: Suggestion[];
  /**
   * Shown before anything was typed (just after `=`, `(`, …): Enter and Tab still commit
   * or move unless the user picked an item with the arrow keys.
   */
  passive?: boolean;
};

export function suggest(
  draft: string,
  caret: number,
  columns: { ref: string; name?: string }[],
  defs: Record<string, unknown>,
): Suggestions | null {
  const token = tokenBeforeCaret(draft, caret);
  const before = draft.slice(0, caret - (token?.length ?? 0));
  // `@` typed already: only this row's columns, completed after the `@`.
  if (before.endsWith("@")) return hereColumns(token ?? "", columns);
  if (!token) return operandExpected(draft, caret) ? starters(columns, defs) : null;
  const lower = token.toLowerCase();
  const items: Suggestion[] = columnItems(
    columns.filter(
      (col) =>
        col.ref.toLowerCase().startsWith(lower) || (col.name ?? "").toLowerCase().startsWith(lower),
    ),
    signatureAt(draft, caret) !== null,
  );
  // A definition matches by its whole path, or by a key further in: =groen offers
  // categorieën.groente, so list items are found without typing the list's name first.
  const byPath: Suggestion[] = [];
  const byKey: Suggestion[] = [];
  for (const { path, value } of defEntries(defs)) {
    const p = path.toLowerCase();
    const bucket = p.startsWith(lower)
      ? byPath
      : p
            .split(".")
            .slice(1)
            .some((key) => key.startsWith(lower))
        ? byKey
        : null;
    bucket?.push({
      kind: "def",
      label: path,
      insert: path,
      detail: `Definition · ${String(value)}`,
    });
  }
  items.push(...byPath, ...byKey);
  for (const name of FUNCTION_NAMES) {
    if (items.length >= 8) break;
    if (name.toLowerCase().startsWith(lower)) {
      const sig = signatureOf(name);
      items.push({
        kind: "fn",
        label: name,
        insert: `${name}(`,
        detail: sig?.summary ?? "Function",
      });
    }
  }
  // An exact, complete match needs no popover.
  const visible = items.slice(0, 8);
  if (visible.length === 1 && visible[0]?.kind !== "fn" && visible[0]?.insert === token)
    return null;
  return visible.length > 0 ? { token, items: visible } : null;
}

const BARE_REF = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;
const quoteRef = (ref: string) => (BARE_REF.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`);
const columnDetail = (col: { ref: string; name?: string }, what: string) =>
  col.name && col.name !== col.ref ? `${what} · ${col.name}` : what;

/**
 * Columns as suggestions: `@prijs` (this row) is what a formula usually wants; inside a
 * function call the whole column (`prijs`, for `SUM(prijs)`) comes first.
 */
function columnItems(columns: { ref: string; name?: string }[], inCall: boolean): Suggestion[] {
  const here = columns.map((col) => {
    const insert = hereText(quoteRef(col.ref));
    return { kind: "col" as const, label: insert, insert, detail: columnDetail(col, "This row") };
  });
  if (!inCall) return here;
  const whole = columns.map((col) => ({
    kind: "col" as const,
    label: quoteRef(col.ref),
    insert: quoteRef(col.ref),
    detail: columnDetail(col, "Whole column"),
  }));
  return [...whole, ...here];
}

/** After a typed `@`: this row's columns whose ref or name starts with `token`. */
function hereColumns(token: string, columns: { ref: string; name?: string }[]): Suggestions | null {
  const lower = token.toLowerCase();
  const items = columns
    .filter(
      (col) =>
        col.ref.toLowerCase().startsWith(lower) || (col.name ?? "").toLowerCase().startsWith(lower),
    )
    .slice(0, 8)
    .map((col) => {
      const ref = hereText(quoteRef(col.ref)).slice(1);
      return {
        kind: "col" as const,
        label: `@${ref}`,
        insert: ref,
        detail: columnDetail(col, "This row"),
      };
    });
  if (items.length === 1 && items[0]?.insert === token) return null;
  return items.length > 0 ? { token, items, passive: token === "" } : null;
}

/** Every leaf of the definitions with its dotted path (lists and mappings nest). */
function defEntries(defs: Record<string, unknown>): { path: string; value: unknown }[] {
  const out: { path: string; value: unknown }[] = [];
  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object" && !Array.isArray(value))
        walk(value as Record<string, unknown>, path);
      else out.push({ path, value });
    }
  };
  walk(defs, "");
  return out;
}

/** Everything that can start an operand: common functions, the sheet's columns, its definitions. */
function starters(
  columns: { ref: string; name?: string }[],
  defs: Record<string, unknown>,
): Suggestions | null {
  const items: Suggestion[] = [];
  for (const name of COMMON_FUNCTIONS) {
    if (!FUNCTION_NAMES.includes(name)) continue;
    items.push({
      kind: "fn",
      label: name,
      insert: `${name}(`,
      detail: signatureOf(name)?.summary ?? "Function",
    });
  }
  items.push(...columnItems(columns, false));
  for (const { path, value } of defEntries(defs))
    items.push({ kind: "def", label: path, insert: path, detail: `Definition · ${String(value)}` });
  return items.length ? { token: "", items, passive: true } : null;
}

/** The innermost open call around the caret and which argument the caret is in. */
export function signatureAt(draft: string, caret: number): { sig: FnSig; arg: number } | null {
  if (!draft.startsWith("=")) return null;
  const before = draft.slice(1, caret);
  const stack: { name: string; arg: number }[] = [];
  let inStr = false;
  for (let i = 0; i < before.length; i += 1) {
    const ch = before[i];
    if (ch === '"') inStr = !inStr;
    if (inStr) continue;
    if (ch === "(") {
      const m = /([A-Za-z_][A-Za-z0-9_.]*)\s*$/.exec(before.slice(0, i));
      stack.push({ name: m?.[1] ?? "", arg: 0 });
    } else if (ch === ")") stack.pop();
    else if (ch === "," && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top) top.arg += 1;
    }
  }
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const frame = stack[i];
    const sig = frame ? signatureOf(frame.name) : undefined;
    if (sig && frame) return { sig, arg: frame.arg };
  }
  return null;
}
