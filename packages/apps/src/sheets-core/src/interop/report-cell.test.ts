import { describe, expect, it } from "vitest";
import { resolveReportCell, type ReportSheet } from "./report-cell";

const sheet = (over: Partial<ReportSheet>): ReportSheet => ({
  id: "s1",
  name: "Prices",
  ref: "prices",
  header: true,
  rows: 3,
  cols: 3,
  ...over,
});

describe("resolveReportCell", () => {
  it("counts the header row", () => {
    expect(resolveReportCell("Prices B3", [sheet({})])).toEqual({ sheetId: "s1", r: 1, c: 1 });
  });
  it("without a header the first row is row 1", () => {
    expect(resolveReportCell("Prices B3", [sheet({ header: false })])).toEqual({
      sheetId: "s1",
      r: 2,
      c: 1,
    });
  });
  it("a sheet name with spaces", () => {
    expect(resolveReportCell("Q1 sales C4", [sheet({ name: "Q1 sales" })])).toEqual({
      sheetId: "s1",
      r: 2,
      c: 2,
    });
  });
  it("a sheet name alone is text", () => {
    expect(resolveReportCell("Prices", [sheet({})])).toBeNull();
  });
  it("past the last row or column", () => {
    expect(resolveReportCell("Prices B5", [sheet({})])).toBeNull();
    expect(resolveReportCell("Prices D2", [sheet({})])).toBeNull();
  });
  it("Sales Q1 next to Sales is a sheet name, not a cell", () => {
    const sheets = [sheet({ id: "a", name: "Sales Q1" }), sheet({ id: "b", name: "Sales" })];
    expect(resolveReportCell("Sales Q1", sheets)).toBeNull();
  });
});
