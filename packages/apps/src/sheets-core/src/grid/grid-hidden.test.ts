import { describe, expect, it } from "vitest";
import { hiddenColumnRuns, showColumnsLabel, showRowsLabel } from "./grid-hidden";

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
});
