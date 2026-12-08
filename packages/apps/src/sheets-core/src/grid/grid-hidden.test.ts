import { describe, expect, it } from "vitest";
import { hiddenColumnRuns, hiddenRowMarks, showColumnsLabel, showRowsLabel } from "./grid-hidden";

const col = (id: string, hidden = false, name = id) => ({ colId: id, ref: id, name, hidden });

describe("hidden runs and chip labels (#2657)", () => {
  it("groups neighbouring hidden columns into one run", () => {
    const runs = hiddenColumnRuns([
      col("a", true),
      col("b"),
      col("c", true),
      col("d", true),
      col("e"),
    ]);
    expect(runs.map((r) => [r.at, r.ids])).toEqual([
      [0, ["a"]],
      [2, ["c", "d"]],
    ]);
  });

  it("names what the chip shows", () => {
    expect(showColumnsLabel(["Prijs"])).toBe("Show Prijs");
    expect(showColumnsLabel(["Prijs", "Aantal"])).toBe("Show Prijs and Aantal");
    expect(showColumnsLabel(["a", "b", "c"])).toBe("Show 3 columns");
    expect(showRowsLabel(3, 1)).toBe("Show row 4");
    expect(showRowsLabel(3, 2)).toBe("Show 2 rows");
  });

  it("marks a run above a row and a run below it to the end, on the same row", () => {
    // Rows 1-5 with rows 3 and 5 hidden (0-based 2 and 4): row 4 carries both.
    expect(hiddenRowMarks(new Set([2, 4]), 3, 5)).toEqual([
      { first: 2, count: 1, end: false },
      { first: 4, count: 1, end: true },
    ]);
    expect(hiddenRowMarks(new Set([2, 3]), 1, 5)).toEqual([]);
    expect(hiddenRowMarks(new Set([3, 4]), 2, 5)).toEqual([{ first: 3, count: 2, end: true }]);
  });
});
