import { describe, expect, it } from "vitest";
import { scan } from "../formula/tokenize";
import { toFileForm, toIdForm } from "./id-refs";

const cols = [
  { colId: "a", ref: "omzet" },
  { colId: "b", ref: "kosten" },
];
const rowIds = ["r_25wsathco4", "r_443acnquqf"];

describe("id form ↔ file form", () => {
  it("keeps the minus between two refs (row ids have no '-')", () => {
    const id = toIdForm("=omzet1-kosten1", cols, rowIds);
    expect(id).toBe("=omzet@r_25wsathco4-kosten@r_25wsathco4");
    expect(toFileForm(id, cols, rowIds)).toBe("=omzet1-kosten1");
  });

  it("scans a subtraction of two id refs as three tokens", () => {
    const spans = scan("omzet@r_25wsathco4-kosten@r_443acnquqf").map((span) => span.raw);
    expect(spans).toEqual(["omzet@r_25wsathco4", "-", "kosten@r_443acnquqf"]);
  });

  it("round-trips ranges and other operators", () => {
    for (const file of ["=SUM(omzet1:omzet2)", "=omzet2*kosten1", "=omzet1/kosten2-1"])
      expect(toFileForm(toIdForm(file, cols, rowIds), cols, rowIds)).toBe(file);
  });
});
