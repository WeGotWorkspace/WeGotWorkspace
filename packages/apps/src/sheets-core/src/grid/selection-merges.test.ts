import { describe, expect, it } from "vitest";
import { cycleWithin, extend, move, single, snapToMerges, step, type Bounds } from "./selection";

const merges = [{ r1: 1, c1: 1, r2: 2, c2: 2 }];
const bounds: Bounds = { rows: 6, cols: 5, merges };

describe("selection over merged cells", () => {
  it("leaves a merge from its far edge", () => {
    expect(step({ r: 1, c: 1 }, "down", bounds)).toEqual({ r: 3, c: 1 });
    expect(step({ r: 1, c: 1 }, "right", bounds)).toEqual({ r: 1, c: 3 });
    expect(step({ r: 1, c: 1 }, "up", bounds)).toEqual({ r: 0, c: 1 });
    expect(step({ r: 1, c: 1 }, "left", bounds)).toEqual({ r: 1, c: 0 });
  });

  it("snaps a click inside a merge to its top-left cell, and a range to whole merges", () => {
    const sel = snapToMerges(single({ r: 2, c: 2 }), merges);
    expect(sel.active).toEqual({ r: 1, c: 1 });
    expect(sel.ranges).toEqual([{ r1: 1, c1: 1, r2: 2, c2: 2 }]);
    const wide = snapToMerges(
      { active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 }, ranges: [{ r1: 0, c1: 0, r2: 1, c2: 1 }] },
      merges,
    );
    expect(wide.ranges).toEqual([{ r1: 0, c1: 0, r2: 2, c2: 2 }]);
  });

  it("moves from the merge, not from inside it, with Shift too", () => {
    expect(move(single({ r: 1, c: 1 }), "down", bounds).active).toEqual({ r: 3, c: 1 });
    const grown = extend(single({ r: 0, c: 1 }), "down", bounds);
    expect(snapToMerges(grown, merges).ranges).toEqual([{ r1: 0, c1: 1, r2: 2, c2: 2 }]);
  });

  it("Tab and Enter skip covered cells inside a larger range, and wrap", () => {
    const h: Bounds = { rows: 6, cols: 5, merges: [{ r1: 0, c1: 0, r2: 0, c2: 1 }] };
    const row = {
      active: { r: 0, c: 0 },
      anchor: { r: 0, c: 0 },
      ranges: [{ r1: 0, c1: 0, r2: 0, c2: 2 }],
    };
    const t1 = cycleWithin(row, "right", h);
    expect(t1.active).toEqual({ r: 0, c: 2 });
    expect(cycleWithin(t1, "right", h).active).toEqual({ r: 0, c: 0 });
    const v: Bounds = { rows: 6, cols: 5, merges: [{ r1: 1, c1: 1, r2: 2, c2: 1 }] };
    const col = {
      active: { r: 1, c: 1 },
      anchor: { r: 0, c: 0 },
      ranges: [{ r1: 0, c1: 0, r2: 4, c2: 2 }],
    };
    expect(cycleWithin(col, "down", v).active).toEqual({ r: 3, c: 1 });
    expect(cycleWithin({ ...col, active: { r: 0, c: 1 } }, "down", v).active).toEqual({
      r: 1,
      c: 1,
    });
    expect(cycleWithin({ ...col, active: { r: 0, c: 0 } }, "up", v).active).toEqual({ r: 4, c: 2 });
  });

  it("leaves a merge and then skips the hidden rows past it", () => {
    const hidden: Bounds = { ...bounds, hiddenRows: new Set([3]) };
    expect(step({ r: 1, c: 1 }, "down", hidden)).toEqual({ r: 4, c: 1 });
    // Walking up from below the hidden row lands on the merge's top-left cell.
    expect(step({ r: 4, c: 1 }, "up", hidden)).toEqual({ r: 2, c: 1 });
  });
});
