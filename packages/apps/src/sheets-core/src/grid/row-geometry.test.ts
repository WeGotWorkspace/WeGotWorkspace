import { describe, expect, it } from "vitest";
import { uniformGeometry, variableGeometry } from "./row-geometry";
import { wrapLines } from "./wrap-measure";

describe("row geometry", () => {
  it("uniform rows are r * height", () => {
    const g = uniformGeometry(10, 36);
    expect(g.top(3)).toBe(108);
    expect(g.at(107)).toBe(2);
    expect(g.at(108)).toBe(3);
    expect(g.at(99999)).toBe(9);
    expect(g.total).toBe(360);
  });

  it("variable rows add up and are found by offset", () => {
    const g = variableGeometry([36, 76, 36, 56]);
    expect(g.top(0)).toBe(0);
    expect(g.top(1)).toBe(36);
    expect(g.top(2)).toBe(112);
    expect(g.top(4)).toBe(204);
    expect(g.total).toBe(204);
    expect(g.at(0)).toBe(0);
    expect(g.at(35)).toBe(0);
    expect(g.at(36)).toBe(1);
    expect(g.at(111)).toBe(1);
    expect(g.at(112)).toBe(2);
    expect(g.at(500)).toBe(3);
    expect(g.height(1)).toBe(76);
  });

  it("a position inside any row maps back to that row", () => {
    const heights = Array.from({ length: 500 }, (_, i) => 36 + (i % 7) * 20);
    const g = variableGeometry(heights);
    for (let r = 0; r < heights.length; r += 37) {
      expect(g.at(g.top(r))).toBe(r);
      expect(g.at(g.top(r) + g.height(r) - 1)).toBe(r);
    }
  });
});

// One unit per character keeps the expected counts easy to read.
const chars = (text: string) => text.length;

describe("wrapLines", () => {
  it("fits on one line", () => expect(wrapLines("hello world", 20, chars)).toBe(1));
  it("breaks between words", () => expect(wrapLines("aaa bbb ccc", 7, chars)).toBe(2));
  it("a newline starts a new line", () => expect(wrapLines("a\nb\n\nc", 20, chars)).toBe(4));
  it("a word wider than the box breaks anywhere", () =>
    expect(wrapLines("abcdefghij", 4, chars)).toBe(3));
  it("empty text is one line", () => expect(wrapLines("", 10, chars)).toBe(1));
});
