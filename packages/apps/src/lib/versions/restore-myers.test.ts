import { describe, expect, it } from "vitest";
import { diffKeys } from "./restore-myers";
import { int, mulberry32 } from "./restore-fuzz-rng";

function apply(a: string[], b: string[], runs: ReturnType<typeof diffKeys>): string[] {
  const out: string[] = [];
  for (const r of runs) {
    if (r.op === "equal") {
      for (let i = 0; i < r.len; i += 1) expect(a[r.a + i]).toBe(b[r.b + i]);
      out.push(...a.slice(r.a, r.a + r.len));
    } else if (r.op === "insert") out.push(...b.slice(r.b, r.b + r.len));
  }
  return out;
}

describe("diffKeys", () => {
  it("rebuilds b from a for random inputs", () => {
    const rng = mulberry32(7);
    for (let t = 0; t < 2000; t += 1) {
      const a = Array.from({ length: int(rng, 0, 20) }, () => String(int(rng, 0, 5)));
      const b = Array.from({ length: int(rng, 0, 20) }, () => String(int(rng, 0, 5)));
      const runs = diffKeys(a, b);
      expect(apply(a, b, runs)).toEqual(b);
      const deleted = runs.filter((r) => r.op === "delete").reduce((s, r) => s + r.len, 0);
      const kept = runs.filter((r) => r.op === "equal").reduce((s, r) => s + r.len, 0);
      expect(deleted + kept).toBe(a.length);
    }
  });

  it("diffs two arrays of 20,000 distinct keys within a time budget", () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 20_000 }, (_, i) => `b${i}`);
    const started = performance.now();
    const runs = diffKeys(a, b);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(apply(a, b, runs)).toEqual(b);
  });
});
