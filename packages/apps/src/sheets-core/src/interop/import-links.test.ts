import { describe, expect, test } from "vitest";
import { convertBook, type SourceBook, type SourceCell } from "./import";

const book = (cells: SourceCell[]): SourceBook => ({
  format: "xlsx",
  formulas: true,
  names: [],
  sheets: [
    {
      name: "Links",
      hidden: false,
      merges: [],
      widths: [],
      validations: new Map(),
      grid: [[{ value: "site" }], ...cells.map((c) => [c])],
    },
  ],
});

describe("import: links (#2663)", () => {
  test("a link with a label becomes a HYPERLINK formula; label = address becomes a plain URL", () => {
    const out = convertBook(
      book([
        { value: "Open", link: "https://example.org/a" },
        { value: "https://example.org/b", link: "https://example.org/b" },
        { value: 'Say "hi"', link: "mailto:a@b.nl" },
      ]),
      "links.xlsx",
    );
    expect(out.text).toContain('"=HYPERLINK(""https://example.org/a"",""Open"")"');
    expect(out.text).toContain("https://example.org/b\n");
    expect(out.text).toContain('"=HYPERLINK(""mailto:a@b.nl"",""Say """"hi"""""")"');
    expect(out.report.items.some((i) => JSON.stringify(i).includes("plain text"))).toBe(false);
  });

  test("an unsafe address stays text and is reported", () => {
    const out = convertBook(
      book([
        { value: "Click", link: "javascript:alert(1)" },
        { value: "Sheet", link: "#Sheet2!A1" },
      ]),
      "links.xlsx",
    );
    expect(out.text).not.toContain("HYPERLINK");
    expect(out.text).not.toContain("javascript");
    expect(out.report.items.some((i) => JSON.stringify(i).includes("plain text"))).toBe(true);
  });
});
