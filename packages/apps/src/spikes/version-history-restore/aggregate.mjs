#!/usr/bin/env node
// Spike #2399 slice 2: aggregate fuzz JSONL into the report tables. Usage: node aggregate.mjs <dir> [summary.json]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const [dir, out] = process.argv.slice(2);
const runs = {};
for (const f of readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) {
  const shape = f.split("-")[0];
  for (const line of readFileSync(`${dir}/${f}`, "utf8").split("\n").filter(Boolean))
    (runs[shape] ??= []).push(JSON.parse(line));
}
const strategies = ["rebuild", "reconcile", "identitySim", "identity", "identityIds"];
const label = {
  rebuild: "(a) rebuild (today's outside write)",
  reconcile: "(c) reconcile (Docs: setContent / y-tiptap; Sheets: Source view)",
  identitySim: "(b') identity, similar blocks/rows only",
  identity: "(b) identity, minimal edits",
  identityIds: "what-if: identity + ids stored with each version",
};
const summary = {};
const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)} %` : "–");
for (const shape of ["docs", "sheets", "text"]) {
  const rs = (runs[shape] ?? []).sort((a, b) => a.seed - b.seed);
  if (!rs.length) continue;
  const off = rs.filter((r) => r.offlineEdits).length;
  const wd = rs.filter((r) => r.wellDefined).length;
  const noOff = rs.filter((r) => !r.offlineEdits).length;
  console.log(
    `\n### ${shape}: ${rs.length} runs, ${off} with offline edits, ${wd} with a defined "old + offline" result, ${rs.filter((r) => r.codecMismatch).length} codec round-trip mismatches (excluded from the exact check)\n`,
  );
  console.log(
    "| strategy | restore alone = old version | no offline edits: final = old | final = old + offline (defined runs) | runs losing offline typing | …of which block/row survived | runs duplicating text | runs resurrecting offline deletes | runs missing old-version text | runs keeping text the old version lacks | median ms | p95 ms |",
  );
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  summary[shape] = { runs: rs.length, offlineEdits: off, wellDefined: wd, strategies: {} };
  for (const s of strategies) {
    const x = rs.map((r) => r.results[s]).filter(Boolean);
    if (!x.length) continue;
    const runsWith = (k) => x.filter((v) => v[k] > 0).length;
    const tokens = (k) => x.reduce((a, v) => a + v[k], 0);
    const ms = x.map((v) => v.ms).sort((a, b) => a - b);
    const row = {
      restoreExact: x.filter((v) => v.restoreExact).length,
      noOfflineExact: x.filter((v) => v.finalExactNoOffline === true).length,
      wellDefinedExact: x.filter((v) => v.wellDefinedExact === true).length,
      wellDefinedChecked: x.filter((v) => v.wellDefinedExact !== null).length,
      ...Object.fromEntries(
        [
          "lost",
          "lostLive",
          "duplicated",
          "resurrected",
          "missing",
          "leftover",
          "dupMoved",
          "lostConflict",
          "missingConflict",
          "resurrectedMoved",
          "dropped",
        ].flatMap((k) => [
          [`${k}Runs`, runsWith(k)],
          [`${k}Tokens`, tokens(k)],
        ]),
      ),
      diverged: x.filter((v) => v.diverged).length,
      msMedian: ms[Math.floor(ms.length / 2)],
      msP95: ms[Math.floor(ms.length * 0.95)],
    };
    summary[shape].strategies[s] = row;
    console.log(
      `| ${label[s]} | ${pct(row.restoreExact, x.length)} | ${row.noOfflineExact}/${noOff} | ${row.wellDefinedExact}/${row.wellDefinedChecked} | ${row.lostRuns} (${row.lostTokens} words) | ${row.lostLiveRuns} | ${row.duplicatedRuns} | ${row.resurrectedRuns} | ${row.missingRuns} | ${row.leftoverRuns} | ${row.msMedian.toFixed(1)} | ${row.msP95.toFixed(1)} |`,
    );
  }
  console.log(
    "\nConflicts (both sides changed the same thing; Yjs picks one, no strategy can be right for everyone):\n",
  );
  console.log(
    "| strategy | offline cell write lost to a restored cell | old text in a block/row deleted offline | text moved offline (split/join) and restored | offline delete of text the old version has elsewhere | offline typing in blocks/rows the old version does not have (dropped as expected) | diverged |",
  );
  console.log("|---|---:|---:|---:|---:|---:|---:|");
  for (const s of strategies) {
    const r = summary[shape].strategies[s];
    if (!r) continue;
    console.log(
      `| ${label[s]} | ${r.lostConflictRuns} | ${r.missingConflictRuns} | ${r.dupMovedRuns} | ${r.resurrectedMovedRuns} | ${r.droppedRuns} | ${r.diverged} |`,
    );
  }
}
if (out) writeFileSync(out, JSON.stringify(summary, null, 2) + "\n");
