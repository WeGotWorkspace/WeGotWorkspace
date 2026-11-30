import { describe, expect, it } from "vitest";
import { FORMULAJS_FUNCTIONS } from "../formula/eval";
import { FUNCTION_NAMES } from "./functions";

describe("autocomplete offers only functions the engine runs", () => {
  it("leaves out the array builders", () => {
    for (const name of ["MUNIT", "MMULT", "TRANSPOSE", "UNIQUE"]) {
      expect(FUNCTION_NAMES).not.toContain(name);
    }
    expect(FUNCTION_NAMES).toContain("SUM");
    expect(FUNCTION_NAMES).toContain("REPT");
    expect(FORMULAJS_FUNCTIONS.has("REPT")).toBe(true);
  });
});
