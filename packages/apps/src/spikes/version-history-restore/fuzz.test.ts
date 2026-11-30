/** @vitest-environment jsdom */
// eslint-disable-next-line no-restricted-imports -- writes fuzz results for the report, never reads source
import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type RunResult, runOne, STRATEGIES } from "./fuzz";
import { docsSim, sheetsSim, textSim, type ShapeSim } from "./sims";

/**
 * Spike #2399 slice 2 fuzz. FUZZ_RUNS (default 20) seeded runs per shape from FUZZ_SEED (default 1);
 * FUZZ_SHAPES picks shapes; FUZZ_OUT writes every run as JSON lines for the report.
 */
const RUNS = Number(process.env.FUZZ_RUNS ?? 20);
const FROM = Number(process.env.FUZZ_SEED ?? 1);
const SHAPES = (process.env.FUZZ_SHAPES ?? "docs,sheets,text").split(",");
const OUT = process.env.FUZZ_OUT;
const sims: Record<string, ShapeSim> = { docs: docsSim, sheets: sheetsSim, text: textSim };

describe.each(SHAPES)("restore fuzz: %s", (shape) => {
  it(`${RUNS} runs`, () => {
    const sim = sims[shape] as ShapeSim;
    const runs: RunResult[] = [];
    for (let seed = FROM; seed < FROM + RUNS; seed += 1) runs.push(runOne(sim, seed));
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(
        `${OUT}/${shape}-${FROM}.jsonl`,
        runs.map((r) => JSON.stringify(r)).join("\n") + "\n",
      );
    }
    for (const s of STRATEGIES) {
      const bad = (f: (r: RunResult) => boolean) => runs.filter(f).length;
      console.log(
        shape,
        s.padEnd(9),
        `restoreExact ${runs.length - bad((r) => !r.results[s].restoreExact)}/${runs.length}`,
        `dup ${bad((r) => r.results[s].duplicated > 0)}`,
        `dupMv ${bad((r) => r.results[s].dupMoved > 0)}`,
        `lost ${bad((r) => r.results[s].lost > 0)}`,
        `lostLive ${bad((r) => r.results[s].lostLive > 0)}`,
        `lostCf ${bad((r) => r.results[s].lostConflict > 0)}`,
        `drop ${bad((r) => r.results[s].dropped > 0)}`,
        `resurr ${bad((r) => r.results[s].resurrected > 0)}`,
        `resMv ${bad((r) => r.results[s].resurrectedMoved > 0)}`,
        `missing ${bad((r) => r.results[s].missing > 0)}`,
        `missCf ${bad((r) => r.results[s].missingConflict > 0)}`,
        `leftover ${bad((r) => r.results[s].leftover > 0)}`,
        `wdExact ${runs.filter((r) => r.results[s].wellDefinedExact === true).length}/${runs.filter((r) => r.results[s].wellDefinedExact !== null).length}`,
        `noOffExact ${runs.filter((r) => r.results[s].finalExactNoOffline === true).length}/${runs.filter((r) => r.results[s].finalExactNoOffline !== null).length}`,
        `diverged ${bad((r) => r.results[s].diverged)}`,
      );
    }
    console.log(
      shape,
      "codecMismatch",
      runs.filter((r) => r.codecMismatch).length,
      "wellDefined",
      runs.filter((r) => r.wellDefined).length,
      "offlineEdits",
      runs.filter((r) => r.offlineEdits).length,
    );
    expect(runs.length).toBe(RUNS);
  }, 3_600_000);
});
