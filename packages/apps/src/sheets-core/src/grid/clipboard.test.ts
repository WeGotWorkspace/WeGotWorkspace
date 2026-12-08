import { describe, expect, it } from "vitest";
import { parseDelimited, readIncoming } from "./clipboard";

describe("parseDelimited", () => {
  it("splits CSV on commas", () => {
    expect(parseDelimited("a,b,c\n1,2,3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });
  it("handles CRLF, a trailing newline and quoted fields", () => {
    expect(parseDelimited('name,note\r\n"Smith, J","say ""hi"""\r\n')).toEqual([
      ["name", "note"],
      ["Smith, J", 'say "hi"'],
    ]);
  });
  it("keeps newlines inside quotes in one cell", () => {
    expect(parseDelimited('a,b\n"x\ny",2')).toEqual([
      ["a", "b"],
      ["x\ny", "2"],
    ]);
  });
  it("prefers semicolons (comma decimals)", () => {
    expect(parseDelimited("a;b\n1,5;2,5")).toEqual([
      ["a", "b"],
      ["1,5", "2,5"],
    ]);
  });
  it("splits on pipes", () => {
    expect(parseDelimited("a|b\n1|2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
  it("tabs still win", () => {
    expect(parseDelimited("a,b\tc\n1\t2")).toEqual([
      ["a,b", "c"],
      ["1", "2"],
    ]);
  });
  it("leaves a sentence with a comma in one cell", () => {
    expect(parseDelimited("Hello, world")).toEqual([["Hello, world"]]);
  });
  it("accepts ragged rows", () => {
    expect(parseDelimited("a,b,c\n1,2,3,4\n5,6")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3", "4"],
      ["5", "6"],
    ]);
  });
  it("keeps empty fields and blank lines", () => {
    expect(parseDelimited("a,,c\n\n,2,")).toEqual([["a", "", "c"], [""], ["", "2", ""]]);
  });
  it("leaves text with a comma-less line alone", () => {
    expect(parseDelimited("one, two\nthree")).toEqual([["one, two"], ["three"]]);
  });
  it("keeps a column of thousands-separated numbers in one column", () => {
    expect(parseDelimited("1,299\n2,499\n10,000")).toEqual([["1,299"], ["2,499"], ["10,000"]]);
    expect(parseDelimited("$1,299\n$24,999")).toEqual([["$1,299"], ["$24,999"]]);
  });
  it("still splits a real CSV with numbers", () => {
    expect(parseDelimited("a,b\n1,299")).toEqual([
      ["a", "b"],
      ["1", "299"],
    ]);
    expect(parseDelimited("name,price\nx,1")).toEqual([
      ["name", "price"],
      ["x", "1"],
    ]);
  });
  it("readIncoming uses it for plain text", () => {
    const inc = readIncoming("", "a,b\n1,2");
    expect(inc?.kind === "text" && inc.rows.map((r) => r.map((c) => c.text))).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});
