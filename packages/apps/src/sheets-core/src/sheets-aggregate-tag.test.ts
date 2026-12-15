import { describe, expect, it } from "vitest";
import { aggregateValue } from "./sheets-aggregate-tag";

describe("aggregateValue for checkboxes", () => {
  it("counts the checked cells, not the filled ones", () => {
    const status = { count: 3, nums: 0, bools: 3, checked: 1, sum: 0, min: 0, max: 0 };
    expect(aggregateValue("count", status)).toBe(1);
  });
  it("counts filled cells when the selection is not all checkboxes", () => {
    const status = { count: 3, nums: 1, bools: 2, checked: 1, sum: 4, min: 4, max: 4 };
    expect(aggregateValue("count", status)).toBe(3);
  });
});
