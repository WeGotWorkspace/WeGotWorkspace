#!/usr/bin/env node
// Median (and min–max) per page over the Lighthouse runs written by lh-run.mjs.
// Usage: node lh-median.mjs <outDir> [--json]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const files = readdirSync(dir).filter((f) => f.endsWith(".summary.json"));
const byPage = {};
for (const f of files) {
  const key = f.replace(/-\d+\.summary\.json$/, "");
  (byPage[key] ??= []).push(JSON.parse(readFileSync(path.join(dir, f), "utf8")));
}
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const order = ["login", "home", "contacts", "calendar", "drive", "docs", "sheets", "chat", "meet"];
const fields = ["score", "fcp", "lcp", "tbt", "cls", "si", "jsShellTransfer", "jsTotalTransfer", "jsShellParsed", "jsTotalParsed", "jsRequests", "totalTransfer", "scriptingMs", "parseCompileMs", "styleLayoutMs", "mainThreadMs", "bootupMs", "unusedJsBytes", "domSize"];
const out = {};
for (const k of order.filter((k) => byPage[k])) {
  const runs = byPage[k];
  out[k] = { runs: runs.length };
  for (const f of fields) {
    const xs = runs.map((r) => r[f]).filter((x) => typeof x === "number");
    out[k][f] = { median: med(xs), min: Math.min(...xs), max: Math.max(...xs) };
  }
  out[k].lcpElement = runs[0].lcpElement;
}
if (process.argv.includes("--json")) { console.log(JSON.stringify(out, null, 1)); process.exit(0); }
const K = (b) => Math.round(b / 1024);
console.log("| Page | Runs | Score | FCP s | LCP s | TBT ms | CLS | JS shell KiB (wire / parsed) | JS page KiB (wire / parsed) | JS reqs | Main thread ms | Scripting ms | Style+layout ms |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const [k, v] of Object.entries(out)) {
  const r = (f, d = 0, div = 1) => (v[f].median / div).toFixed(d);
  const rng = (f, d = 0, div = 1) => `${(v[f].min / div).toFixed(d)}–${(v[f].max / div).toFixed(d)}`;
  console.log(`| ${k} | ${v.runs} | ${r("score")} (${rng("score")}) | ${r("fcp", 1, 1000)} | ${r("lcp", 1, 1000)} (${rng("lcp", 1, 1000)}) | ${r("tbt")} (${rng("tbt")}) | ${r("cls", 3)} | ${K(v.jsShellTransfer.median)} / ${K(v.jsShellParsed.median)} | ${K(v.jsTotalTransfer.median)} / ${K(v.jsTotalParsed.median)} | ${r("jsRequests")} | ${r("mainThreadMs")} | ${r("scriptingMs")} | ${r("styleLayoutMs")} |`);
}
