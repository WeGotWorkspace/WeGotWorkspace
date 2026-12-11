import { describe, expect, it } from "vitest";
import { meetGridColumnsFor, meetRemoteTilesThatFit } from "@/meet-core/src/meet-grid-fit";

describe("meetGridColumnsFor", () => {
  it("lays a portrait phone out in two columns, two people stacked", () => {
    const portrait = { width: 358, height: 600 };
    expect(meetGridColumnsFor(2, portrait).columns).toBe(1);
    expect(meetGridColumnsFor(5, portrait).columns).toBe(2);
    expect(meetGridColumnsFor(8, portrait)).toEqual({ columns: 2, fits: true });
    expect(meetGridColumnsFor(9, portrait).fits).toBe(false);
  });

  it("gives a short landscape stage one more column to keep a row on screen", () => {
    const landscape = { width: 780, height: 260 };
    // Five tiles: three across would need two 152 px rows (316 px); four across fit.
    expect(meetGridColumnsFor(5, landscape)).toEqual({ columns: 4, fits: true });
  });

  it("keeps the count-based columns where they fit", () => {
    expect(meetGridColumnsFor(10, { width: 1100, height: 640 })).toEqual({
      columns: 4,
      fits: true,
    });
  });
});

describe("meetRemoteTilesThatFit", () => {
  it("fits a portrait phone in two columns and a landscape one in up to four", () => {
    expect(meetRemoteTilesThatFit({ width: 358, height: 600 })).toBe(7);
    // Eight tiles at 186 px across, two rows.
    expect(meetRemoteTilesThatFit({ width: 780, height: 260 })).toBe(7);
    // A shorter landscape stage: one row.
    expect(meetRemoteTilesThatFit({ width: 780, height: 170 })).toBe(2);
  });

  it("never packs tiles narrower than the minimum", () => {
    expect(meetGridColumnsFor(18, { width: 780, height: 260 }).fits).toBe(false);
  });

  it("fits nine or more remote tiles on a laptop stage", () => {
    expect(meetRemoteTilesThatFit({ width: 1100, height: 640 })).toBeGreaterThanOrEqual(9);
  });

  it("limits nothing before the stage is measured, and always fits one", () => {
    expect(meetRemoteTilesThatFit({ width: 0, height: 0 })).toBeGreaterThan(12);
    expect(meetRemoteTilesThatFit({ width: 300, height: 50 })).toBe(1);
  });
});
