// Ranges that follow a sort: formulas keep pointing at the same positions (spike 9).

import { HEADER_ROW } from "../formula/eval";

const REF = String.raw`(?:'(?:[^']|'')*'|[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*)`;
const SHEET = String.raw`[A-Za-z0-9_]+`;
const ID = String.raw`[A-Za-z0-9_]+`;
export const RANGE = new RegExp(
  `(?:(${SHEET})!)?(\\$?${REF})@(\\$?)(${ID}):(?:(${SHEET})!)?(\\$?${REF})@(\\$?)(${ID})`,
  "g",
);

/**
 * Sort moves values, not the frame (spike 9): a range whose endpoints were at positions
 * i..j covers i..j again. Integration slice: ranges that point into the sorted sheet from
 * another sheet (`s_x!a@r1:s_x!a@r9`) are rewritten too; ranges of the sorted sheet that
 * point elsewhere are left alone.
 */
export function rewriteRangesForSort(
  value: string,
  ownSheet: string,
  sortedSheet: string,
  oldIndex: ReadonlyMap<string, number>,
  newOrder: readonly string[],
): string {
  if (!value.startsWith("=") || !value.includes(":")) return value;
  return value.replace(
    RANGE,
    (
      whole,
      s1: string | undefined,
      r1: string,
      d1: string,
      a: string,
      s2: string | undefined,
      r2: string,
      d2: string,
      b: string,
    ) => {
      const sheetA = s1 ?? ownSheet;
      const sheetB = s2 ?? sheetA;
      if (sheetA !== sortedSheet || sheetB !== sortedSheet) return whole;
      // The header row never moves in a sort: a corner on it stays, the other corner follows.
      const moved = (id: string) => {
        if (id === HEADER_ROW) return id;
        const i = oldIndex.get(id);
        return i === undefined ? undefined : newOrder[i];
      };
      const na = moved(a);
      const nb = moved(b);
      if (na === undefined || nb === undefined) return whole;
      return `${s1 ? `${s1}!` : ""}${r1}@${d1}${na}:${s2 ? `${s2}!` : ""}${r2}@${d2}${nb}`;
    },
  );
}
