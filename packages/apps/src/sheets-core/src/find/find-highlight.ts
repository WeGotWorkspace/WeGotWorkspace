// #2653: the matches of the open sheet, tinted in the grid by cell id (as the comment flags are),
// the one the search is on a little stronger. A sheet with very many matches tints the first ones.
import type { FindMatch } from "./find";

const MAX_TINTED = 3000;

export function findMarkerCss(
  matches: readonly FindMatch[],
  current: FindMatch | undefined,
  sheetId: string,
): string {
  const cell = (m: FindMatch) => `.sheets-workspace__paper [id$="-cell-${m.r}-${m.c}"]`;
  const here = matches.filter((m) => m.sheetId === sheetId).slice(0, MAX_TINTED);
  if (here.length === 0) return "";
  const rules = [
    `${here.map(cell).join(",\n")} { box-shadow: inset 0 0 0 100vmax oklch(0.88 0.14 95 / 0.5); }`,
  ];
  if (current && current.sheetId === sheetId)
    rules.push(`${cell(current)} { box-shadow: inset 0 0 0 100vmax oklch(0.8 0.17 70 / 0.65); }`);
  return rules.join("\n");
}
