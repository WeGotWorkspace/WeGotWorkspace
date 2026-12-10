import { describe, expect, it } from "vitest";
import { selectedIndices } from "./grid-menu-items";

const bounds = { rows: 10, cols: 6 };

describe("selectedIndices (hide several headers at once)", () => {
  it("joins separate whole-column ranges and skips repeats", () => {
    const ranges = [
      { r1: 0, c1: 1, r2: 9, c2: 2 },
      { r1: 0, c1: 4, r2: 9, c2: 4 },
      { r1: 0, c1: 2, r2: 9, c2: 3 },
    ];
    expect(selectedIndices(ranges, "col", bounds)).toEqual([1, 2, 3, 4]);
  });

  it("ignores ranges that are not whole rows", () => {
    const ranges = [
      { r1: 2, c1: 0, r2: 3, c2: 5 },
      { r1: 6, c1: 1, r2: 6, c2: 2 },
    ];
    expect(selectedIndices(ranges, "row", bounds)).toEqual([2, 3]);
  });
});

describe("selectedIndices for a cell selection", () => {
  it("takes the columns and rows of any range when whole is not required", () => {
    const ranges = [
      { r1: 2, c1: 1, r2: 3, c2: 2 },
      { r1: 6, c1: 4, r2: 6, c2: 4 },
    ];
    expect(selectedIndices(ranges, "col", bounds, false)).toEqual([1, 2, 4]);
    expect(selectedIndices(ranges, "row", bounds, false)).toEqual([2, 3, 6]);
  });
});
