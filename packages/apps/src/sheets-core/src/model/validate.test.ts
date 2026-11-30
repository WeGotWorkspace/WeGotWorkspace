import { describe, expect, it } from "vitest";
import { validationProblem } from "./validate";

const defs = { categorieën: { groente: "Groente", zuivel: "Zuivel" }, maten: ["S", "M", "L"] };

describe("validationProblem", () => {
  it("passes without rules", () => {
    expect(validationProblem("x", undefined, defs)).toBeNull();
  });

  it("required: empty fails, anything else passes", () => {
    expect(validationProblem("", { required: true }, defs)).toMatch(/required/);
    expect(validationProblem(undefined, { required: true }, defs)).toMatch(/required/);
    expect(validationProblem("a", { required: true }, defs)).toBeNull();
  });

  it("an empty optional cell passes every other rule", () => {
    expect(validationProblem("", { range: { min: 1 }, pattern: "^x$" }, defs)).toBeNull();
  });

  it("range: number, whole, min and max", () => {
    const rule = { range: { min: 0, max: 100, integer: true } };
    expect(validationProblem("abc", rule, defs)).toMatch(/number/);
    expect(validationProblem(2.5, rule, defs)).toMatch(/whole/);
    expect(validationProblem(-1, rule, defs)).toMatch(/0 or more/);
    expect(validationProblem(101, rule, defs)).toMatch(/100 or less/);
    expect(validationProblem(50, rule, defs)).toBeNull();
    expect(validationProblem("50", rule, defs)).toBeNull();
  });

  it("list: an array, a mapping def's keys, a list def's items", () => {
    expect(validationProblem("actief", { list: ["actief", "inactief"] }, defs)).toBeNull();
    expect(validationProblem("weg", { list: ["actief", "inactief"] }, defs)).toMatch(/actief/);
    expect(validationProblem("zuivel", { list: "categorieën" }, defs)).toBeNull();
    expect(validationProblem("Zuivel", { list: "categorieën" }, defs)).toMatch(/groente/);
    expect(validationProblem("M", { list: "maten" }, defs)).toBeNull();
  });

  it("list: an unknown def or a range formula is not checked", () => {
    expect(validationProblem("x", { list: "onbekend" }, defs)).toBeNull();
    expect(validationProblem("x", { list: "=categorieën!id1:id3" }, defs)).toBeNull();
  });

  it("pattern: must match; a broken pattern is skipped", () => {
    const rule = { pattern: "^[0-9]{4}[A-Z]{2}$" };
    expect(validationProblem("1234AB", rule, defs)).toBeNull();
    expect(validationProblem("12AB", rule, defs)).toMatch(/pattern/);
    expect(validationProblem("x", { pattern: "(" }, defs)).toBeNull();
  });

  it("a formula error is not a validation problem", () => {
    expect(validationProblem("#REF!", { required: true, pattern: "^a$" }, defs)).toBeNull();
  });
});
