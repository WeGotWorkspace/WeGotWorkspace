import { describe, expect, it } from "vitest";
import { sourceViewLineCount, sourceViewLines } from "@/source-view/src/source-view-lines";

describe("sourceViewLines", () => {
  it("returns a single empty line for empty buffer", () => {
    expect(sourceViewLines("")).toEqual([""]);
  });

  it("normalizes CRLF", () => {
    expect(sourceViewLines("a\r\nb")).toEqual(["a", "b"]);
  });
});

describe("sourceViewLineCount", () => {
  it("returns 1 for empty buffer", () => {
    expect(sourceViewLineCount("")).toBe(1);
  });

  it("counts newline-separated lines", () => {
    expect(sourceViewLineCount("a\nb\nc")).toBe(3);
    expect(sourceViewLineCount("a\n")).toBe(2);
  });

  it("normalizes CRLF", () => {
    expect(sourceViewLineCount("a\r\nb")).toBe(2);
  });
});
