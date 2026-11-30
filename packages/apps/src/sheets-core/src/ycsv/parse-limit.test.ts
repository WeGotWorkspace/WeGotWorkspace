import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { buildYcsvSeed } from "../collab/shape";
import { parseBook } from "../model/file";
import { applySourceText } from "../model/source-apply";
import { parse, YCSV_MAX_CELLS, YcsvTooLargeError } from "./parse";

/** One row of 100k commas, then 100k one-cell lines: ~300 KB that pads to 10^10 cells. */
function raggedBomb(): string {
  return `${",".repeat(100_000)}\n${"1\n".repeat(100_000)}`;
}

/** A sheet body of `width` columns × `rows` rows from very little text. */
function wideBody(width: number, rows: number): string {
  return `${",".repeat(width - 1)}\n${"1\n".repeat(rows - 1)}`;
}

describe("cell cap on open", () => {
  it("refuses a ragged file before padding it", () => {
    const started = performance.now();
    expect(() => parse(raggedBomb())).toThrow(YcsvTooLargeError);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("refuses the seed too, instead of the one-column fallback", () => {
    const started = performance.now();
    expect(() => buildYcsvSeed(raggedBomb(), undefined, true)).toThrow(YcsvTooLargeError);
    expect(() => buildYcsvSeed(raggedBomb())).toThrow(YcsvTooLargeError);
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it("leaves the doc untouched when the source view gets one", () => {
    const doc = new Y.Doc();
    const result = applySourceText(doc, raggedBomb());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem.message).toMatch(/too large/);
  });

  it("counts all sheets of a book together", () => {
    const body = wideBody(2_000, Math.ceil(YCSV_MAX_CELLS / 2 / 2_000) + 10);
    const text = `---\nsheets:\n  - ref: one\n    header: false\n  - ref: two\n    header: false\n---\n${body}---\n${body}`;
    // One sheet alone fits; two do not.
    expect(() => parseBook(`---\nheader: false\n---\n${body}`)).not.toThrow();
    expect(() => buildYcsvSeed(text)).toThrow(YcsvTooLargeError);
  });

  it("still opens a normal ragged file", () => {
    const file = parse("a,b,c\n1\n2,3\n");
    expect(file.rows).toEqual([
      ["1", "", ""],
      ["2", "3", ""],
    ]);
  });
});
