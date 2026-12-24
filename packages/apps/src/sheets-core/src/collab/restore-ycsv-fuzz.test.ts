import { describe, expect, it } from "vitest";
import {
  fuzzFirstSeed,
  fuzzRunCount,
  runRestoreFuzz,
  summarizeFuzz,
} from "@/lib/versions/restore-fuzz";
import { sheetsSim } from "./restore-ycsv-fuzz-sim";

/**
 * The Sheets restore fuzz in CI (Epic #2399, plan.md Chunk B): 1,000 seeded runs.
 * Thresholds: "old version + offline edits" in ≥ 99 % of defined runs, no diverged
 * replicas, no duplicated cell text.
 */
const RUNS = fuzzRunCount(process.env);
const FIRST = fuzzFirstSeed(process.env);

describe("restore fuzz: sheets", () => {
  it(`${RUNS} seeded runs meet the thresholds`, () => {
    const results = Array.from({ length: RUNS }, (_, i) => runRestoreFuzz(sheetsSim, FIRST + i));
    const s = summarizeFuzz(results);
    console.info("restore fuzz sheets", JSON.stringify(s));
    expect(s.restoreExact).toBe(s.runs);
    expect(s.noOfflineExact).toBe(s.noOfflineRuns);
    expect(s.wellDefinedExact / s.wellDefinedRuns).toBeGreaterThanOrEqual(0.99);
    expect(s.divergedSeeds).toEqual([]);
    expect(s.duplicatedSeeds).toEqual([]);
  }, 1_800_000);
});
