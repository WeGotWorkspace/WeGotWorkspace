// #2653: find and replace in a spreadsheet. Pure text rules; `find-book.ts` feeds it the cells.

export type FindOptions = {
  matchCase: boolean;
  /** The whole cell must equal the search text, not just contain it. */
  wholeCell: boolean;
  /** Also search the formula text of formula cells (a formula is otherwise found by its result). */
  formulas: boolean;
  /** Every sheet, not only this one. */
  allSheets: boolean;
  /** The search text is a regular expression (JavaScript's); the replacement may use `$1`, `$&`. */
  regex: boolean;
};

export const DEFAULT_FIND_OPTIONS: FindOptions = {
  matchCase: false,
  wholeCell: false,
  formulas: false,
  allSheets: false,
  regex: false,
};

/** One cell that matches. Replace can only change a cell whose stored text matches. */
export type FindMatch = {
  sheetId: string;
  r: number;
  c: number;
  rowId: string;
  colId: string;
  /** In a hidden row or column, or one the person's filter hides: listed, not stepped or replaced. */
  hidden: boolean;
  /** The stored text matches, so Replace can change it (else only the shown text does). */
  replaceable: boolean;
};

export type FindProblem =
  /** The pattern is not a regular expression. */
  | "invalid"
  /** Too long or built to run for ages (nested repeats): refused before it can freeze the page. */
  | "risky"
  /** The search ran out of its time budget: the matches found so far are shown. */
  | "stopped";

export type Matcher = {
  test: (text: string) => boolean;
  /** Where the matches sit in a text: [start, end) pairs, none empty, in order. */
  ranges: (text: string) => [number, number][];
  replace: (text: string, replacement: string) => string;
};

/** Longest pattern, longest cell text a pattern runs on, and the time one search may take. */
export const REGEX_MAX_PATTERN = 200;
export const REGEX_MAX_TEXT = 5000;
export const REGEX_BUDGET_MS = 1000;
/** `(a+)+`, `(a*)*`: a repeat inside a repeat, the shape that backtracks without end. */
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;

const fold = (text: string, options: FindOptions) =>
  options.matchCase ? text : text.toLowerCase();

function plainMatcher(query: string, options: FindOptions): Matcher {
  const needle = fold(query, options);
  return {
    ranges: (text) => {
      if (needle === "") return [];
      const hay = fold(text, options);
      // A letter that changes length when folded (İ) makes the positions unreliable.
      if (hay.length !== text.length) return [];
      if (options.wholeCell) return hay === needle ? [[0, text.length]] : [];
      const out: [number, number][] = [];
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length))
        out.push([at, at + needle.length]);
      return out;
    },
    test: (text) =>
      options.wholeCell ? fold(text, options) === needle : fold(text, options).includes(needle),
    replace: (text, replacement) => {
      const hay = fold(text, options);
      if (options.wholeCell) return hay === needle ? replacement : text;
      let out = "";
      let from = 0;
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, from)) {
        out += text.slice(from, at) + replacement;
        from = at + needle.length;
      }
      return out + text.slice(from);
    },
  };
}

/** `$1`, `$<name>`, `$&`, `` $` ``, `$'` and `$$` in a replacement, as `String.replace` reads them. */
function expand(replacement: string, args: unknown[]): string {
  const at = args.findIndex((arg, i) => i > 0 && typeof arg === "number");
  const groups = args.slice(1, at) as (string | undefined)[];
  const whole = args[0] as string;
  const text = args[at + 1] as string;
  const last = args[args.length - 1];
  const named = typeof last === "object" && last !== null ? (last as Record<string, string>) : {};
  const offset = args[at] as number;
  return replacement.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g, (token, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return whole;
    if (key === "`") return text.slice(0, offset);
    if (key === "'") return text.slice(offset + whole.length);
    if (key.startsWith("<")) return named[key.slice(1, -1)] ?? "";
    const n = Number(key);
    return n >= 1 && n <= groups.length ? (groups[n - 1] ?? "") : token;
  });
}

function regexMatcher(re: RegExp): Matcher {
  // A match with nothing in it (`^`, `.*` at the end) is not a match: it would be found in every
  // cell, and Replace all would put text everywhere. `matchAll` and `replace` step past it.
  return {
    ranges: (text) =>
      text.length > REGEX_MAX_TEXT
        ? []
        : [...text.matchAll(re)]
            .filter((m) => m[0] !== "")
            .map((m) => [m.index, m.index + m[0].length] as [number, number]),
    test: (text) => {
      if (text.length > REGEX_MAX_TEXT) return false;
      for (const m of text.matchAll(re)) if (m[0] !== "") return true;
      return false;
    },
    replace: (text, replacement) =>
      text.length > REGEX_MAX_TEXT
        ? text
        : text.replace(re, (...args: unknown[]) =>
            args[0] === "" ? "" : expand(replacement, args),
          ),
  };
}

/** The text rules for a search, or why there are none. */
export function compileQuery(
  query: string,
  options: FindOptions,
): { matcher: Matcher } | { problem: FindProblem } {
  if (!options.regex) return { matcher: plainMatcher(query, options) };
  if (query.length > REGEX_MAX_PATTERN || NESTED_REPEAT.test(query)) return { problem: "risky" };
  const flags = options.matchCase ? "g" : "gi";
  try {
    new RegExp(query, flags); // alone first: the anchors below must not mend a broken pattern
    return {
      matcher: regexMatcher(new RegExp(options.wholeCell ? `^(?:${query})$` : query, flags)),
    };
  } catch {
    return { problem: "invalid" };
  }
}

/** Does `text` match `query`? An empty query matches nothing. */
export function textMatches(text: string, query: string, options: FindOptions): boolean {
  if (query === "") return false;
  const compiled = compileQuery(query, options);
  return "matcher" in compiled && compiled.matcher.test(text);
}

/** `text` with every match of `query` replaced (the whole text in whole-cell mode). */
export function replaceText(
  text: string,
  query: string,
  replacement: string,
  options: FindOptions,
): string {
  const compiled = query === "" ? null : compileQuery(query, options);
  return compiled && "matcher" in compiled ? compiled.matcher.replace(text, replacement) : text;
}

/** The cells of one sheet, as the search needs them. */
export type FindSheet = {
  sheetId: string;
  rowIds: readonly string[];
  colIds: readonly string[];
  /** The stored text in file form (a formula as typed, `=…`). */
  stored: (r: number, c: number) => string;
  /** What the cell shows (a formula's result, a number as formatted). */
  shown: (r: number, c: number) => string;
  isHidden: (r: number, c: number) => boolean;
  /** Not the top-left cell of a merge: empty by rule, never found. */
  isCovered: (r: number, c: number) => boolean;
};

/**
 * Every matching cell of the sheets, in reading order (sheet by sheet, row by row). The shown
 * text is searched; the stored text too when it is a formula and `formulas` is on, or when it
 * differs from what the cell shows (a formatted number, a date).
 */
export type FindResult = { matches: FindMatch[]; problem: FindProblem | null };

export function findInSheets(
  sheets: readonly FindSheet[],
  query: string,
  options: FindOptions,
): FindResult {
  if (query === "") return { matches: [], problem: null };
  const compiled = compileQuery(query, options);
  if ("problem" in compiled) return { matches: [], problem: compiled.problem };
  const { matcher } = compiled;
  const started = performance.now();
  const out: FindMatch[] = [];
  for (const sheet of sheets) {
    for (let r = 0; r < sheet.rowIds.length; r += 1) {
      // One pattern on a long sheet must not hold the page: stop and say so.
      if (options.regex && performance.now() - started > REGEX_BUDGET_MS)
        return { matches: out, problem: "stopped" };
      for (let c = 0; c < sheet.colIds.length; c += 1) {
        const stored = sheet.stored(r, c);
        if (stored === "" || sheet.isCovered(r, c)) continue;
        const isFormula = stored.startsWith("=");
        const storedHit = (!isFormula || options.formulas) && matcher.test(stored);
        if (!storedHit && !matcher.test(sheet.shown(r, c))) continue;
        out.push({
          sheetId: sheet.sheetId,
          r,
          c,
          rowId: sheet.rowIds[r] as string,
          colId: sheet.colIds[c] as string,
          hidden: sheet.isHidden(r, c),
          replaceable: storedHit,
        });
      }
    }
  }
  return { matches: out, problem: null };
}

/** The matches Next and Replace work on: the ones the person can see. */
export const visibleMatches = (matches: readonly FindMatch[]): FindMatch[] =>
  matches.filter((match) => !match.hidden);

/** Where a match sits relative to a position, in reading order (sheets in `order`). */
export function compareAt(
  a: { sheetId: string; r: number; c: number },
  b: { sheetId: string; r: number; c: number },
  order: readonly string[],
): number {
  const sheets = order.indexOf(a.sheetId) - order.indexOf(b.sheetId);
  return sheets || a.r - b.r || a.c - b.c;
}

/** The first match at or after `from` (`after`: strictly after), wrapping round to the start. */
export function matchFrom(
  matches: readonly FindMatch[],
  from: { sheetId: string; r: number; c: number } | null,
  order: readonly string[],
  after = false,
): FindMatch | undefined {
  if (matches.length === 0) return undefined;
  if (!from) return matches[0];
  const next = matches.find((m) => {
    const cmp = compareAt(m, from, order);
    return after ? cmp > 0 : cmp >= 0;
  });
  return next ?? matches[0];
}

/** The last match strictly before `from`, wrapping round to the end. */
export function matchBefore(
  matches: readonly FindMatch[],
  from: { sheetId: string; r: number; c: number } | null,
  order: readonly string[],
): FindMatch | undefined {
  if (matches.length === 0) return undefined;
  if (!from) return matches[matches.length - 1];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    if (compareAt(matches[i] as FindMatch, from, order) < 0) return matches[i];
  }
  return matches[matches.length - 1];
}
