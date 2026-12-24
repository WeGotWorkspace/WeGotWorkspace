import { describe, expect, it } from "vitest";
import { suggestTargets, type NameBoxSource } from "./name-box-suggest";

const source: NameBoxSource = {
  columns: [
    { ref: "prijs", label: "prijs", name: "Prijs per stuk" },
    { ref: "aantal", label: "aantal" },
  ],
  rowCount: 12,
  sheets: [
    { id: "s1", name: "Orders" },
    { id: "s2", name: "Prijslijst" },
  ],
  currentSheetId: "s1",
};

describe("suggestTargets", () => {
  it("suggests nothing for an empty query or a range", () => {
    expect(suggestTargets("", source)).toEqual([]);
    expect(suggestTargets("prijs1:aantal3", source)).toEqual([]);
  });

  it("matches columns by ref or heading, and other sheets by name", () => {
    const labels = suggestTargets("prijs", source).map((o) => `${o.kind}:${o.label}`);
    expect(labels).toContain("column:prijs");
    expect(labels).toContain("sheet:Prijslijst");
    expect(labels).not.toContain("sheet:Orders");
  });

  it("lists the rows of a column whose number starts with the digits", () => {
    const labels = suggestTargets("prijs1", source).map((o) => o.label);
    expect(labels.slice(0, 4)).toEqual(["prijs1", "prijs10", "prijs11", "prijs12"]);
  });

  it("puts an exact match first and is case-insensitive", () => {
    expect(suggestTargets("AANTAL3", source)[0]).toMatchObject({ kind: "cell", label: "aantal3" });
  });
});
