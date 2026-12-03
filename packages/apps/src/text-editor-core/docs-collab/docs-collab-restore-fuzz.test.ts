/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import {
  fuzzFirstSeed,
  fuzzRunCount,
  runRestoreFuzz,
  summarizeFuzz,
} from "@/lib/versions/restore-fuzz";
import { docsSim, textSim } from "./docs-collab-restore-fuzz-sims";

/**
 * The restore fuzz in CI (Epic #2399, plan.md Chunk B): 1,000 seeded runs per shape.
 * Thresholds: the final document equals "old version + offline edits" in ≥ 99 % of the
 * runs where that is defined, replicas never diverge, and plain text is never duplicated.
 */
const RUNS = fuzzRunCount(process.env);
const FIRST = fuzzFirstSeed(process.env);

describe.each([
  { sim: docsSim, noDuplicates: false },
  { sim: textSim, noDuplicates: true },
])("restore fuzz: $sim.name", ({ sim, noDuplicates }) => {
  it(`${RUNS} seeded runs meet the thresholds`, () => {
    const results = Array.from({ length: RUNS }, (_, i) => runRestoreFuzz(sim, FIRST + i));
    const s = summarizeFuzz(results);
    console.info(`restore fuzz ${sim.name}`, JSON.stringify(s));
    expect(s.restoreExact).toBe(s.runs);
    expect(s.noOfflineExact).toBe(s.noOfflineRuns);
    expect(s.wellDefinedExact / s.wellDefinedRuns).toBeGreaterThanOrEqual(0.99);
    expect(s.divergedSeeds).toEqual([]);
    if (noDuplicates) expect(s.duplicatedSeeds).toEqual([]);
  }, 1_800_000);
});
