import vectorsJson from "../../../../api/tests/fixtures/versions/line-diff-vectors.json";
import { describe, expect, it } from "vitest";
import { applyEditScript, lineDiffScript, sha256Hex } from "./line-diff";

/**
 * The shared conformance vectors of the edit script (Epic #2399): the PHP
 * `LineDiffVectorsTest` runs the same file, so both ports stay interchangeable.
 */
type Vectors = {
  defaults: { maxEdits: number; maxDiffBytes: number; budgetMs: number };
  diff: Array<{
    name: string;
    base: string;
    target: string;
    maxEdits?: number;
    maxDiffBytes?: number;
    script: unknown;
    sha256: string;
  }>;
  apply: Array<{
    name: string;
    base: string;
    script: unknown;
    valid: boolean;
    sha256: string | null;
  }>;
};

const vectors = vectorsJson as unknown as Vectors;

describe("LineDiff conformance vectors", () => {
  it.each(vectors.diff.map((v) => [v.name, v] as const))("diff %s", async (_name, vector) => {
    const script = lineDiffScript(vector.base, vector.target, {
      maxEdits: vector.maxEdits ?? vectors.defaults.maxEdits,
      maxDiffBytes: vector.maxDiffBytes ?? vectors.defaults.maxDiffBytes,
      budgetMs: vectors.defaults.budgetMs,
    });
    expect(script).toEqual(vector.script);
    if (script !== null) {
      const applied = applyEditScript(vector.base, script);
      expect(applied).toBe(vector.target);
      expect(await sha256Hex(applied)).toBe(vector.sha256);
    }
  });

  it.each(vectors.apply.map((v) => [v.name, v] as const))("apply %s", async (_name, vector) => {
    if (!vector.valid) {
      expect(() => applyEditScript(vector.base, vector.script)).toThrow();
      return;
    }
    expect(await sha256Hex(applyEditScript(vector.base, vector.script))).toBe(vector.sha256);
  });

  it("stops once the output passes the size limit", () => {
    expect(() => applyEditScript("", { v: 1, ops: [["i", ["abcdef\n"]]] }, 4)).toThrow(
      expect.objectContaining({ tooLarge: true }),
    );
  });
});
