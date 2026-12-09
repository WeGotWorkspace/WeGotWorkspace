import { describe, expect, it } from "vitest";
import {
  distinctValues,
  filteredColumnIds,
  filteredRows,
  isFiltering,
  searchValues,
  withExcluded,
} from "./filter";

const data = [
  ["a", "10"],
  ["b", "2"],
  ["a", ""],
  ["c", "10"],
];
const colIds = ["c1", "c2"];
const textAt = (r: number, c: number) => data[r]![c]!;

describe("filter", () => {
  it("hides the rows whose value is switched off, in every filtered column", () => {
    const f = withExcluded(withExcluded(null, "c1", ["a"]), "c2", ["10"]);
    expect([...filteredRows(4, colIds, f, textAt)]).toEqual([0, 2, 3]);
  });
  it("hides nothing without a filter or with an empty list", () => {
    expect(filteredRows(4, colIds, null, textAt).size).toBe(0);
    expect(filteredRows(4, colIds, withExcluded(null, "c1", []), textAt).size).toBe(0);
    expect(isFiltering(withExcluded(null, "c1", []))).toBe(false);
  });
  it("keeps protected rows and ignores unknown columns", () => {
    const f = withExcluded(withExcluded(null, "c1", ["a"]), "gone", ["x"]);
    expect([...filteredRows(4, colIds, f, textAt, (r) => r === 0)]).toEqual([2]);
    expect(filteredColumnIds(f)).toEqual(["c1", "gone"]);
  });
  it("lists distinct values with counts, blank last, numbers by size", () => {
    expect(distinctValues(4, colIds, 1, null, textAt)).toEqual([
      { value: "2", count: 1 },
      { value: "10", count: 2 },
      { value: "", count: 1 },
    ]);
  });
  it("counts over the rows other columns leave, and keeps own switched-off values", () => {
    const f = withExcluded(withExcluded(null, "c1", ["a"]), "c2", ["2"]);
    expect(distinctValues(4, colIds, 1, f, textAt)).toEqual([
      { value: "2", count: 1 },
      { value: "10", count: 1 },
    ]);
    expect(distinctValues(4, colIds, 0, f, textAt).map((v) => v.value)).toEqual(["a", "c"]);
  });
  it("searches the value text", () => {
    const list = distinctValues(4, colIds, 1, null, textAt);
    expect(searchValues(list, "1").map((v) => v.value)).toEqual(["10"]);
    expect(searchValues(list, "blank").map((v) => v.value)).toEqual([""]);
    expect(searchValues(list, " ")).toHaveLength(3);
  });
});
