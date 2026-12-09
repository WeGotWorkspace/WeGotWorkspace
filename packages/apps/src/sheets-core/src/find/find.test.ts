import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIND_OPTIONS,
  findInSheets,
  matchBefore,
  matchFrom,
  replaceText,
  textMatches,
  visibleMatches,
  type FindSheet,
} from "./find";

const opts = DEFAULT_FIND_OPTIONS;

function sheet(sheetId: string, cells: string[][], shown?: string[][], hidden = new Set<string>()) {
  const out: FindSheet = {
    sheetId,
    rowIds: cells.map((_, r) => `r${r}`),
    colIds: (cells[0] ?? []).map((_, c) => `c${c}`),
    stored: (r, c) => cells[r]?.[c] ?? "",
    shown: (r, c) => shown?.[r]?.[c] ?? cells[r]?.[c] ?? "",
    isHidden: (r, c) => hidden.has(`${r}:${c}`) || hidden.has(`${r}:*`),
    isCovered: () => false,
  };
  return out;
}

describe("text rules (#2653)", () => {
  it("ignores case unless asked, and matches the whole cell on request", () => {
    expect(textMatches("Apple pie", "apple", opts)).toBe(true);
    expect(textMatches("Apple pie", "apple", { ...opts, matchCase: true })).toBe(false);
    expect(textMatches("Apple pie", "apple", { ...opts, wholeCell: true })).toBe(false);
    expect(textMatches("Apple", "apple", { ...opts, wholeCell: true })).toBe(true);
    expect(textMatches("anything", "", opts)).toBe(false);
  });

  it("replaces every occurrence, keeps the rest, and the whole text in whole-cell mode", () => {
    expect(replaceText("a-A-a", "a", "xy", opts)).toBe("xy-xy-xy");
    expect(replaceText("a-A-a", "a", "x", { ...opts, matchCase: true })).toBe("x-A-x");
    expect(replaceText("Brood", "brood", "Bread", { ...opts, wholeCell: true })).toBe("Bread");
    expect(replaceText("Brood en brood", "brood", "", opts)).toBe(" en ");
    expect(replaceText("aa", "a", "aa", opts)).toBe("aaaa");
  });
});

describe("finding in sheets (#2653)", () => {
  const cells = [
    ["Brood", "1.5", "=1+1"],
    ["Melk", "2", "=brood1"],
  ];
  const shown = [
    ["Brood", "€1,50", "2"],
    ["Melk", "€2,00", "Brood"],
  ];

  it("finds the shown text of a formatted cell; only the stored text can be replaced", () => {
    const hits = findInSheets([sheet("a", cells, shown)], "€1", opts);
    expect(hits.map((h) => [h.r, h.c, h.replaceable])).toEqual([[0, 1, false]]);
    const stored = findInSheets([sheet("a", cells, shown)], "1.5", opts);
    expect(stored.map((h) => [h.r, h.c, h.replaceable])).toEqual([[0, 1, true]]);
  });

  it("finds a formula by its result, and by its text only when asked", () => {
    const s = sheet("a", cells, shown);
    expect(findInSheets([s], "brood", opts).map((h) => [h.r, h.c, h.replaceable])).toEqual([
      [0, 0, true],
      [1, 2, false],
    ]);
    const withFormulas = findInSheets([s], "brood", { ...opts, formulas: true });
    expect(withFormulas.map((h) => [h.r, h.c, h.replaceable])).toEqual([
      [0, 0, true],
      [1, 2, true],
    ]);
  });

  it("marks hidden cells and keeps them out of the visible ones", () => {
    const hits = findInSheets([sheet("a", cells, shown, new Set(["0:*"]))], "o", opts);
    expect(hits.some((h) => h.hidden)).toBe(true);
    expect(visibleMatches(hits).every((h) => !h.hidden)).toBe(true);
  });

  it("steps in reading order across sheets and wraps round", () => {
    const sheets = [sheet("a", [["x", "x"]]), sheet("b", [["x"]])];
    const hits = findInSheets(sheets, "x", opts);
    const order = ["a", "b"];
    expect(hits).toHaveLength(3);
    const from = { sheetId: "a", r: 0, c: 0 };
    expect(matchFrom(hits, from, order)?.c).toBe(0);
    expect(matchFrom(hits, from, order, true)?.c).toBe(1);
    expect(matchFrom(hits, { sheetId: "a", r: 0, c: 1 }, order, true)?.sheetId).toBe("b");
    expect(matchFrom(hits, { sheetId: "b", r: 0, c: 0 }, order, true)).toBe(hits[0]);
    expect(matchBefore(hits, from, order)).toBe(hits[2]);
    expect(matchBefore(hits, { sheetId: "b", r: 0, c: 0 }, order)?.c).toBe(1);
  });
});
