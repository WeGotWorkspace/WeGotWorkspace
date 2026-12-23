import { describe, expect, it } from "vitest";
import { meetScrollGridLayout } from "@/meet-core/src/use-meet-call-grid";

const desktop = { width: 1100, height: 700 };

describe("meetScrollGridLayout", () => {
  it("lays out everyone when they all fit the first screen", () => {
    expect(meetScrollGridLayout(4, 10, desktop)).toEqual({ columns: 2, rows: 2 });
  });

  it("keeps only whole rows in view when more people are in the call than the first screen holds", () => {
    const twelve = meetScrollGridLayout(12, 10, desktop);
    expect(twelve.columns).toBe(meetScrollGridLayout(10, 10, desktop).columns);
    expect(twelve.columns * twelve.rows).toBeLessThanOrEqual(10);
    expect(twelve.columns * (twelve.rows + 1)).toBeGreaterThan(10);
  });

  it("is one tile for one person", () => {
    expect(meetScrollGridLayout(1, 10, desktop)).toEqual({ columns: 1, rows: 1 });
  });
});
