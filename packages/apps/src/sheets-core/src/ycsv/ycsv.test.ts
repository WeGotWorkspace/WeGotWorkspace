import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, parseBook, textToDoc } from "../model/file";
import { parseCsv, serializeCsv, detectDialect } from "./csv";
import { detectHeader } from "./header";
import { splitYcsv } from "./split";

const roundTrip = (text: string): string => {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  return docToText(doc);
};

describe("CSV (§7)", () => {
  it("keeps blank rows (they keep their number) and drops trailing ones", () => {
    expect(parseCsv("a,b\n\n1,2\n\n\n")).toEqual([["a", "b"], [], ["1", "2"]]);
  });

  it("reads CRLF records and normalises CR inside a quoted field to LF", () => {
    expect(parseCsv('a,"x\r\ny"\r\n1,2\r\n')).toEqual([
      ["a", "x\ny"],
      ["1", "2"],
    ]);
  });

  it("quotes a value holding a `---` line, so naive splitters still split right", () => {
    expect(serializeCsv([["a"], ["x\n---\ny"]])).toBe('a\n"x\n---\ny"\n');
  });

  it("detects a semicolon dialect, CRLF and a BOM", () => {
    expect(detectDialect("﻿a;b\r\n1;2\r\n")).toEqual({ delimiter: ";", eol: "\r\n", bom: true });
  });
});

describe("splitting (§2, A.2)", () => {
  it("has no frontmatter unless the first line is `---`; a later `---` is data", () => {
    const blocks = splitYcsv("a,b\n---\n1,2\n");
    expect(blocks.hasFrontmatter).toBe(false);
    expect(blocks.bodies).toHaveLength(1);
  });

  it("splits bodies only outside quoted fields", () => {
    const text = '---\nsheets:\n  - ref: one\n  - ref: two\n---\na\n"x\n---\ny"\n---\nb\n2\n';
    const blocks = splitYcsv(text);
    expect(blocks.bodies).toEqual(['a\n"x\n---\ny"\n', "b\n2\n"]);
  });
});

describe("header detection (§4.1)", () => {
  it("D4: a number in row 1 means no header", () => {
    expect(
      detectHeader([
        ["Appels", "6"],
        ["Brood", "2"],
      ]),
    ).toBe(false);
  });
  it("D6: text over numbers is a header", () => {
    expect(
      detectHeader([
        ["product", "prijs"],
        ["Appels", "0.45"],
      ]),
    ).toBe(true);
  });
  it("D7: all text repeating below is no header", () => {
    expect(
      detectHeader([
        ["a", "b"],
        ["c", "d"],
        ["a", "e"],
      ]),
    ).toBe(false);
  });
});

describe("workbook files", () => {
  it("row 1 is the first data row; the header is row 0 (§7.1)", () => {
    const book = parseBook("product,prijs\nAppels,0.45\nBrood,2.99\n");
    expect(book.sheets[0]?.file.header).toEqual(["product", "prijs"]);
    expect(book.sheets[0]?.file.rows[0]).toEqual(["Appels", "0.45"]);
  });

  it("a plain CSV round-trips byte for byte in its own dialect (§2.4)", () => {
    const csv = "﻿naam;bedrag\r\nAnn;1,5\r\n\r\nBob;=2\r\n";
    expect(roundTrip(csv)).toBe(csv);
  });

  it("a `=` in a plain CSV is text, not a formula (§2.4)", () => {
    const book = parseBook("a,b\nx,=1+1\n");
    expect(book.sheets[0]?.file.rows[0]).toEqual(["x", "'=1+1"]);
  });

  it("header: false keeps every row as data and is written back", () => {
    const text =
      "---\nycsv_version: 1\nheader: false\ncolumns:\n  - ref: a\n  - ref: b\n---\n1,2\n3,4\n";
    expect(roundTrip(text)).toBe(text);
  });

  it("a multi-sheet file with a quoted `---` survives a round trip", () => {
    const text = roundTrip(
      '---\nsheets:\n  - ref: one\n  - ref: two\n---\na\n"x\n---\ny"\n---\nb\n=one!a1\n',
    );
    const book = parseBook(text);
    expect(book.sheets).toHaveLength(2);
    expect(book.sheets[0]?.file.rows[0]).toEqual(["x\n---\ny"]);
    expect(book.sheets[1]?.file.rows[0]).toEqual(["=one!a1"]);
  });
});

describe("size limit", () => {
  it("refuses a narrow-file-times-wide-row blow-up before padding", async () => {
    const { parse } = await import("./parse");
    const text = `${",".repeat(100_000)}\n${"x\n".repeat(100_000)}`;
    expect(() => parse(text)).toThrow(/too large to open/);
  });
});
