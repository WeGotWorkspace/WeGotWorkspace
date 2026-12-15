import { describe, expect, it } from "vitest";
import { planFill, planFillCopy } from "./fill-plan";

const ctx = { colRefs: ["a", "b", "c"], rowIds: ["1", "2", "3", "4", "5"], rowIndex: new Map() };
const grid = (cells: Record<string, string>) => (r: number, c: number) => cells[`${r}:${c}`] ?? "";

describe("fill copy with merges", () => {
  it("Ctrl+D over A1:C2 with B1:C1 merged gives C2 the merge's value", () => {
    const merges = [{ r1: 0, c1: 1, r2: 0, c2: 2 }];
    const raw = grid({ "0:0": "x", "0:1": "y" });
    const out = planFillCopy({ r1: 0, c1: 0, r2: 1, c2: 2 }, "down", merges, raw, ctx);
    expect(out).toEqual([
      { r: 1, c: 0, value: "x" },
      { r: 1, c: 1, value: "y" },
      { r: 1, c: 2, value: "y" },
    ]);
  });
});

describe("fill drag with merges", () => {
  it("continues a merged number past the far edge of the merge", () => {
    const merges = [{ r1: 0, c1: 0, r2: 1, c2: 0 }];
    const out = planFill(
      { r1: 0, c1: 0, r2: 1, c2: 0 },
      { r1: 0, c1: 0, r2: 3, c2: 0 },
      true,
      merges,
      grid({ "0:0": "5" }),
      ctx,
    );
    expect(out).toEqual([
      { r: 2, c: 0, value: "6" },
      { r: 3, c: 0, value: "7" },
    ]);
  });

  it("continues a merged date to the right, past the far column", () => {
    const merges = [{ r1: 0, c1: 0, r2: 0, c2: 1 }];
    const out = planFill(
      { r1: 0, c1: 0, r2: 0, c2: 1 },
      { r1: 0, c1: 0, r2: 0, c2: 3 },
      false,
      merges,
      grid({ "0:0": "2026-01-01" }),
      ctx,
    );
    expect(out).toEqual([
      { r: 0, c: 2, value: "2026-01-02" },
      { r: 0, c: 3, value: "2026-01-03" },
    ]);
  });

  it("fills up from the near edge", () => {
    const out = planFill(
      { r1: 2, c1: 0, r2: 2, c2: 0 },
      { r1: 0, c1: 0, r2: 2, c2: 0 },
      true,
      undefined,
      grid({ "2:0": "5" }),
      ctx,
    );
    expect(out).toEqual([
      { r: 1, c: 0, value: "4" },
      { r: 0, c: 0, value: "3" },
    ]);
  });
});
