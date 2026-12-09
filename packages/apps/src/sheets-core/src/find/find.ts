// #2653: find and replace in a spreadsheet. Pure text rules; `find-book.ts` feeds it the cells.

export type FindOptions = {
  matchCase: boolean;
  /** The whole cell must equal the search text, not just contain it. */
  wholeCell: boolean;
  /** Also search the formula text of formula cells (a formula is otherwise found by its result). */
  formulas: boolean;
  /** Every sheet, not only this one. */
  allSheets: boolean;
};

export const DEFAULT_FIND_OPTIONS: FindOptions = {
  matchCase: false,
  wholeCell: false,
  formulas: false,
  allSheets: false,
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

const fold = (text: string, options: FindOptions) =>
  options.matchCase ? text : text.toLowerCase();

/** Does `text` match `query`? An empty query matches nothing. */
export function textMatches(text: string, query: string, options: FindOptions): boolean {
  if (query === "") return false;
  const a = fold(text, options);
  const b = fold(query, options);
  return options.wholeCell ? a === b : a.includes(b);
}

/** `text` with every match of `query` replaced (the whole text in whole-cell mode). */
export function replaceText(
  text: string,
  query: string,
  replacement: string,
  options: FindOptions,
): string {
  if (!textMatches(text, query, options)) return text;
  if (options.wholeCell) return replacement;
  const a = fold(text, options);
  const b = fold(query, options);
  let out = "";
  let from = 0;
  for (let at = a.indexOf(b); at >= 0; at = a.indexOf(b, from)) {
    out += text.slice(from, at) + replacement;
    from = at + b.length;
  }
  return out + text.slice(from);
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
export function findInSheets(
  sheets: readonly FindSheet[],
  query: string,
  options: FindOptions,
): FindMatch[] {
  if (query === "") return [];
  const out: FindMatch[] = [];
  for (const sheet of sheets) {
    for (let r = 0; r < sheet.rowIds.length; r += 1) {
      for (let c = 0; c < sheet.colIds.length; c += 1) {
        const stored = sheet.stored(r, c);
        if (stored === "" || sheet.isCovered(r, c)) continue;
        const isFormula = stored.startsWith("=");
        const storedHit = (!isFormula || options.formulas) && textMatches(stored, query, options);
        if (!storedHit && !textMatches(sheet.shown(r, c), query, options)) continue;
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
  return out;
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
