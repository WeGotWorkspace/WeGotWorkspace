// Spike only. Summarises run-relay.mjs outputs: per room size and mode, the median
// join time and the PHP requests all peers sent in the 20 s after the newcomer joined.
//   node summarize-relay.mjs results/relay-*.json
import fs from "node:fs";
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
for (const file of process.argv.slice(2)) {
  // A .log holds one JSON row per line (sign/verify as counts only); a .json holds everything.
  const d = file.endsWith(".log")
    ? { drop: 0, introLeaves: false, bench: null, keyFirst: { ms: NaN }, keyAgain: { ms: NaN },
        rows: fs.readFileSync(file, "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l))
          .filter((r) => !r.error).map((r) => ({ ...r, signMs: [], verifyMs: [] })) }
    : JSON.parse(fs.readFileSync(file, "utf8"));
  console.log(`\n## ${file}  drop=${d.drop} introLeaves=${d.introLeaves}`);
  console.log("bench (ms per op):", JSON.stringify(d.bench), "key first/again:", r1(d.keyFirst.ms), r1(d.keyAgain.ms));
  const groups = new Map();
  for (const row of d.rows) { const k = `${row.n}|${row.mode}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(row); }
  console.log("| peers | mode | trials | linked all | join ms (median, min–max) | PHP requests (median) | of which poll / send / join | newcomer PHP | fallbacks | sign+verify ms per join |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const [k, rows] of groups) {
    const [n, mode] = k.split("|");
    const ok = rows.filter((r) => r.joinMs != null);
    const js = ok.map((r) => r.joinMs);
    const crypto = rows.map((r) => r.signMs.reduce((a, b) => a + b, 0) + r.verifyMs.reduce((a, b) => a + b, 0));
    console.log(`| ${n} | ${mode} | ${rows.length} | ${ok.length}/${rows.length} | ${r1(med(js))} (${r1(Math.min(...js))}–${r1(Math.max(...js))}) | ${med(rows.map((r) => r.php.total))} | ${med(rows.map((r) => r.php.poll))} / ${med(rows.map((r) => r.php.send))} / ${med(rows.map((r) => r.php.join))} | ${med(rows.map((r) => r.newcomerPhp.join + r.newcomerPhp.poll + r.newcomerPhp.send))} | ${rows.map((r) => r.fallbacks).join(",")} | ${r1(med(crypto))} |`);
  }
}
