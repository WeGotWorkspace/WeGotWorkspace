import { describe, expect, it } from "vitest";
import { typeProblem, validationProblem } from "./validate";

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

describe("typeProblem (spec §5)", () => {
  it("never flags empty values, errors or plain text columns", () => {
    expect(typeProblem("", "number")).toBeNull();
    expect(typeProblem(undefined, "boolean")).toBeNull();
    expect(typeProblem("#DIV/0", "date")).toBeNull();
    expect(typeProblem("foo", "string")).toBeNull();
    expect(typeProblem("foo", undefined)).toBeNull();
  });

  it("number, currency and percent need a number", () => {
    for (const type of ["number", "currency", "percent"] as const) {
      expect(typeProblem(12.5, type)).toBeNull();
      expect(typeProblem("7", type)).toBeNull();
      expect(typeProblem("foo", type)).toBe("Use a number.");
      expect(typeProblem(true, type)).toBe("Use a number.");
    }
  });

  it("yes/no accepts only true and false", () => {
    expect(typeProblem(true, "boolean")).toBeNull();
    expect(typeProblem(false, "boolean")).toBeNull();
    expect(typeProblem("yes", "boolean")).toBe("Use true or false.");
    expect(typeProblem(1, "boolean")).toBe("Use true or false.");
  });

  it("date, time and datetime need something that reads as one", () => {
    expect(typeProblem("2026-03-01", "date")).toBeNull();
    expect(typeProblem(46027, "date")).toBeNull();
    expect(typeProblem("soon", "date")).toBe("Use a date.");
    expect(typeProblem("09:30", "time")).toBeNull();
    expect(typeProblem("later", "time")).toBe("Use a time.");
    expect(typeProblem("2026-03-01T09:30", "datetime")).toBeNull();
    expect(typeProblem("later", "datetime")).toBe("Use a date and time.");
  });

  it("a rule problem comes first, then the type", () => {
    expect(validationProblem("foo", { required: true }, defs, "number")).toBe("Use a number.");
    expect(validationProblem("", { required: true }, defs, "number")).toMatch(/required/);
  });

  it("list_warn words the list problem as a warning", () => {
    const rule = { list: ["a", "b"] };
    expect(validationProblem("c", rule, defs)).toBe("Choose one of: a, b.");
    expect(validationProblem("c", { ...rule, list_warn: true }, defs)).toMatch(/^Warning: /);
    expect(validationProblem("a", { ...rule, list_warn: true }, defs)).toBeNull();
  });

  it("flags a time that is not a clock time", () => {
    expect(typeProblem("25:99", "time")).toBe("Use a time.");
    expect(typeProblem("24:00", "time")).toBe("Use a time.");
    expect(typeProblem("9:05", "time")).toBeNull();
    expect(typeProblem("23:59:59", "time")).toBeNull();
  });
});
