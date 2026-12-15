import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { textToDoc } from "../model/file";
import { docToXlsx } from "./export";
import { convertBook, readXlsx, type SourceBook, type SourceCell } from "./import";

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

  test("lost rich text and bold are still reported, also on a link cell", () => {
    const out = convertBook(
      book([
        { value: "Open", link: "https://example.org/a", rich: true, bold: true },
        { value: "plain", bold: true, rich: true },
      ]),
      "links.xlsx",
    );
    const text = JSON.stringify(out.report.items);
    expect(text).toContain("Mixed text styles inside a cell were dropped");
    expect(text).toContain("Bold text in single cells is not kept");
    // Reports group by message, so both rows (a link, a plain cell) show up.
    expect(text).toContain("Links A2");
    expect(text).toContain("Links A3");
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
    expect(out.report.items.some((i) => JSON.stringify(i).includes("plain text"))).toBe(true);
  });
});

describe("export: links (#2663)", () => {
  const TEXT = [
    "---",
    "ycsv_version: 1",
    "---",
    "site,kind",
    "https://example.org/a,plain",
    '"=HYPERLINK(""https://example.org/b"",""Open b"")",label',
    "mailto:a@b.nl,mail",
    '"=HYPERLINK(""javascript:alert(1)"",""Nope"")",unsafe',
    "",
  ].join("\n");

  test("link cells are written as hyperlinks and read back as links", async () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const { bytes } = await docToXlsx(doc);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const links = book.sheets[0]!.grid.flat().flatMap((c) => (c?.link ? [c.link] : []));
    expect(links).toEqual(["https://example.org/a", "https://example.org/b", "mailto:a@b.nl"]);
    const back = convertBook(book, "x.xlsx").text;
    expect(back).toContain("https://example.org/a,plain");
    expect(back).toContain('"=HYPERLINK(""https://example.org/b"",""Open b"")"');
    expect(back).toContain("mailto:a@b.nl");
  });
});
