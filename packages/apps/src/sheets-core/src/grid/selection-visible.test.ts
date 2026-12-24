import { describe, expect, it } from "vitest";
import { cycleWithin, dataEdge, move, single, step, type Bounds } from "./selection";
import { cellHidden, homeEndTarget, pageTarget } from "./selection-visible";

const hide = (rows: number[], extra: Partial<Bounds> = {}): Bounds => ({
  rows: 10,
  cols: 4,
  hiddenRows: new Set(rows),
  ...extra,
});
const range = (r1: number, c1: number, r2: number, c2: number) => ({
  active: { r: r1, c: c1 },
  anchor: { r: r1, c: c1 },
  ranges: [{ r1, c1, r2, c2 }],
});

describe("Enter and Tab inside a selection skip hidden rows", () => {
  it("Enter walks the shown rows of a column and wraps", () => {
    const b = hide([1, 2]);
    const sel = range(0, 0, 4, 0);
    expect(cycleWithin(sel, "down", b).active).toEqual({ r: 3, c: 0 });
    expect(cycleWithin({ ...sel, active: { r: 4, c: 0 } }, "down", b).active).toEqual({
      r: 0,
      c: 0,
    });
    expect(cycleWithin({ ...sel, active: { r: 3, c: 0 } }, "up", b).active).toEqual({ r: 0, c: 0 });
  });
  it("Tab moves along a row that is shown, and over hidden columns", () => {
    const b = hide([], { hiddenCols: new Set([1]) });
    expect(cycleWithin(range(0, 0, 1, 2), "right", b).active).toEqual({ r: 0, c: 2 });
  });
  it("starts from a selection that ends on a hidden row", () => {
    const b = hide([4]);
    const sel = { ...range(2, 0, 4, 0), active: { r: 4, c: 0 } };
    expect(cycleWithin(sel, "down", b).active).toEqual({ r: 2, c: 0 });
  });
  it("stays put when the whole range is hidden", () => {
    const b = hide([1, 2, 3]);
    const sel = range(1, 0, 3, 0);
    expect(cycleWithin(sel, "down", b)).toEqual(sel);
  });
});

describe("Ctrl+arrow, Home/End and paging skip hidden rows", () => {
  const filled = new Set(["0:0", "1:0", "2:0", "5:0", "6:0"]);
  const isEmpty = (r: number, c: number) => !filled.has(`${r}:${c}`);
  it("jumps over hidden rows to the next shown data edge", () => {
    const b = hide([1, 2]);
    // From row 0 the next shown row is 3 (empty): go on to the next filled one, row 5.
    expect(dataEdge({ r: 0, c: 0 }, "down", b, isEmpty)).toEqual({ r: 5, c: 0 });
    expect(dataEdge({ r: 6, c: 0 }, "up", b, isEmpty)).toEqual({ r: 5, c: 0 });
    expect(dataEdge({ r: 5, c: 0 }, "up", b, isEmpty)).toEqual({ r: 0, c: 0 });
  });
  it("lands on a shown row when the sheet edge is hidden", () => {
    const b = hide([8, 9]);
    expect(dataEdge({ r: 6, c: 0 }, "down", b, isEmpty)).toEqual({ r: 7, c: 0 });
  });
  it("stays when only hidden rows lie ahead", () => {
    expect(dataEdge({ r: 6, c: 0 }, "down", hide([7, 8, 9]), isEmpty)).toEqual({ r: 6, c: 0 });
  });
  it("Ctrl+Home / Ctrl+End find the first and last shown row", () => {
    const b = hide([0, 1, 9]);
    expect(homeEndTarget("Home", true, { r: 5, c: 2 }, b)).toEqual({ r: 2, c: 0 });
    expect(homeEndTarget("End", true, { r: 5, c: 2 }, b)).toEqual({ r: 8, c: 3 });
    expect(homeEndTarget("Home", false, { r: 5, c: 2 }, b)).toEqual({ r: 5, c: 0 });
  });
  it("PageDown / PageUp land on the nearest shown row", () => {
    const b = hide([4, 5, 6]);
    expect(pageTarget({ r: 0, c: 1 }, 5, b)).toEqual({ r: 7, c: 1 });
    expect(pageTarget({ r: 9, c: 1 }, -4, b)).toEqual({ r: 3, c: 1 });
    expect(pageTarget({ r: 8, c: 1 }, 5, hide([9]))).toEqual({ r: 8, c: 1 });
  });
});

describe("a merge whose top row is hidden", () => {
  // Merge over rows 2-4 and columns 1-2; the filter hides rows 2 and 3, row 4 is shown.
  const merges = [{ r1: 2, c1: 1, r2: 4, c2: 2 }];
  const b = hide([2, 3], { merges });
  it("counts as shown on its top-left cell while a covered row is shown", () => {
    expect(cellHidden({ r: 2, c: 1 }, b)).toBe(false);
    expect(cellHidden({ r: 3, c: 1 }, b)).toBe(true);
    expect(cellHidden({ r: 2, c: 1 }, hide([2, 3, 4], { merges }))).toBe(true);
  });
  it("arrow keys leave it sideways from its first shown row", () => {
    expect(step({ r: 2, c: 1 }, "right", b)).toEqual({ r: 4, c: 3 });
    expect(step({ r: 2, c: 1 }, "left", b)).toEqual({ r: 4, c: 0 });
    expect(step({ r: 2, c: 1 }, "down", b)).toEqual({ r: 5, c: 1 });
    expect(step({ r: 2, c: 1 }, "up", b)).toEqual({ r: 1, c: 1 });
  });
  it("Ctrl+arrow, Home/End and paging start from its first shown row", () => {
    const empty = () => true;
    expect(dataEdge({ r: 2, c: 1 }, "right", b, empty)).toEqual({ r: 4, c: 3 });
    expect(dataEdge({ r: 2, c: 1 }, "left", b, empty)).toEqual({ r: 4, c: 0 });
    expect(dataEdge({ r: 2, c: 1 }, "down", b, empty)).toEqual({ r: 9, c: 1 });
    expect(homeEndTarget("Home", false, { r: 2, c: 1 }, b)).toEqual({ r: 4, c: 0 });
    expect(homeEndTarget("End", false, { r: 2, c: 1 }, b)).toEqual({ r: 4, c: 3 });
    expect(pageTarget({ r: 2, c: 1 }, 5, b)).toEqual({ r: 9, c: 1 });
  });
  it("a jump from above stops on a filled anchor", () => {
    const isEmpty = (r: number, c: number) => !(r === 2 && c === 1);
    expect(dataEdge({ r: 0, c: 1 }, "down", b, isEmpty)).toEqual({ r: 2, c: 1 });
  });
  it("arrow keys reach it from above and below", () => {
    expect(move(single({ r: 1, c: 1 }), "down", b).active.r).toBe(4);
    expect(move(single({ r: 5, c: 1 }), "up", b).active.r).toBe(4);
  });
});
