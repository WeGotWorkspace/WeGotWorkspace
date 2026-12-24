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

const found = (...args: Parameters<typeof findInSheets>) => findInSheets(...args).matches;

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

  it("keeps positions when lower-casing would change the text length (İ)", () => {
    expect(replaceText("İstanbul ist", "ist", "X", opts)).toBe("İstanbul X");
    expect(replaceText("AİB", "b", "X", opts)).toBe("AİX");
    expect(replaceText("İstanbul", "İ", "X", opts)).toBe("Xstanbul");
    expect(textMatches("AİB", "b", opts)).toBe(true);
    expect(replaceText("a$b", "$", "$&", opts)).toBe("a$&b");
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
    const hits = found([sheet("a", cells, shown)], "€1", opts);
    expect(hits.map((h) => [h.r, h.c, h.replaceable])).toEqual([[0, 1, false]]);
    const stored = found([sheet("a", cells, shown)], "1.5", opts);
    expect(stored.map((h) => [h.r, h.c, h.replaceable])).toEqual([[0, 1, true]]);
  });

  it("finds a formula by its result, and by its text only when asked", () => {
    const s = sheet("a", cells, shown);
    expect(found([s], "brood", opts).map((h) => [h.r, h.c, h.replaceable])).toEqual([
      [0, 0, true],
      [1, 2, false],
    ]);
    const withFormulas = found([s], "brood", { ...opts, formulas: true });
    expect(withFormulas.map((h) => [h.r, h.c, h.replaceable])).toEqual([
      [0, 0, true],
      [1, 2, true],
    ]);
  });

  it("marks hidden cells and keeps them out of the visible ones", () => {
    const hits = found([sheet("a", cells, shown, new Set(["0:*"]))], "o", opts);
    expect(hits.some((h) => h.hidden)).toBe(true);
    expect(visibleMatches(hits).every((h) => !h.hidden)).toBe(true);
  });

  it("steps in reading order across sheets and wraps round", () => {
    const sheets = [sheet("a", [["x", "x"]]), sheet("b", [["x"]])];
    const hits = found(sheets, "x", opts);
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

describe("regular expressions (#2653)", () => {
  const re = { ...opts, regex: true };

  it("matches a pattern, with case and whole cell as flags and anchors", () => {
    expect(textMatches("Appel 12", "\\d+", re)).toBe(true);
    expect(textMatches("Appel", "^app", re)).toBe(true);
    expect(textMatches("Appel", "^app", { ...re, matchCase: true })).toBe(false);
    expect(textMatches("Appel 12", "\\d+", { ...re, wholeCell: true })).toBe(false);
    expect(textMatches("12", "\\d+", { ...re, wholeCell: true })).toBe(true);
    // The whole-cell anchors do not mend a broken pattern.
    expect(textMatches("ab", "a)(b", { ...re, wholeCell: true })).toBe(false);
  });

  it("replaces with groups, $& and named groups; $$ is a dollar", () => {
    expect(replaceText("Jan Jansen", "(\\w+) (\\w+)", "$2, $1", re)).toBe("Jansen, Jan");
    expect(replaceText("a1b22", "\\d+", "<$&>", re)).toBe("a<1>b<22>");
    expect(replaceText("2027-03", "(?<y>\\d+)-(?<m>\\d+)", "$<m>/$<y>", re)).toBe("03/2027");
    expect(replaceText("5", "\\d", "$$$&", re)).toBe("$5");
    expect(replaceText("a", "a", "$1", re)).toBe("$1");
    expect(replaceText("A1", "a", "x", re)).toBe("x1");
    expect(replaceText("A1", "a", "x", { ...re, matchCase: true })).toBe("A1");
  });

  it("an empty match is no match: ^ and .* neither find nor loop", () => {
    expect(textMatches("abc", "^", re)).toBe(false);
    expect(textMatches("abc", "x*", re)).toBe(false);
    expect(replaceText("abc", "x*", "-", re)).toBe("abc");
    expect(replaceText("abc", ".*", "-", re)).toBe("-");
    expect(replaceText("a b", "\\s*", "_", re)).toBe("a_b");
  });

  it("names a pattern that is not valid, and one that could run for ever", () => {
    const hits = (q: string) => findInSheets([sheet("a", [["aaaa"]])], q, re);
    expect(hits("(").problem).toBe("invalid");
    expect(hits("[a-").problem).toBe("invalid");
    // Built from parts: the pattern is the point of the test, not a regular expression to scan.
    expect(hits(["(a+", ")+$"].join("")).problem).toBe("risky");
    expect(hits("a".repeat(201)).problem).toBe("risky");
    expect(hits("a+").problem).toBeNull();
    expect(hits("(").matches).toEqual([]);
  });

  it("runs on a text of limited length only", () => {
    expect(textMatches("a".repeat(5001), "a", re)).toBe(false);
  });

  it("stops after its time budget and keeps what it found", () => {
    const rows = Array.from({ length: 200 }, () => ["abc"]);
    const slow = sheet("a", rows);
    let calls = 0;
    const realNow = performance.now.bind(performance);
    performance.now = () => realNow() + calls++ * 400;
    try {
      const result = findInSheets([slow], "b", re);
      expect(result.problem).toBe("stopped");
      expect(result.matches.length).toBeGreaterThan(0);
      expect(result.matches.length).toBeLessThan(200);
    } finally {
      performance.now = realNow;
    }
  });
});
