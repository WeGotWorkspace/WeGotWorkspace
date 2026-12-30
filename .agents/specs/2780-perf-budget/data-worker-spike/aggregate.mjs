#!/usr/bin/env node
// Median per page x rate of the trace-breakdown results in <dir>. Usage: node aggregate.mjs <dir> [whole|toReady|allTasksWhole]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
const [dir, part = "whole"] = process.argv.slice(2);
const runs = readdirSync(dir).filter((f) => /-\dx-r\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const groups = new Map();
for (const r of runs) { const k = `${r.page} ${r.rate}x`; (groups.get(k) ?? groups.set(k, []).get(k)).push(r); }
const cols = ["longMs", "tbt", "data", "derive", "react", "layout", "otherApp", "gc", "other"];
console.log(`| page | n | ready ms | long-task ms | TBT | data | derive | React | style/layout | other app JS | GC | other |`);
console.log(`|---|---|---|---|---|---|---|---|---|---|---|---|`);
for (const [k, rs] of [...groups.entries()].sort()) {
  const m = Object.fromEntries(cols.map((c) => [c, Math.round(med(rs.map((r) => r[part][c])))]));
  // Shares from summed ms over rounds (stabler than a median of shares).
  const sum = (c) => rs.reduce((n, r) => n + r[part][c], 0);
  const tot = sum("longMs");
  const pct = (c) => `${m[c]} (${tot ? Math.round((100 * sum(c)) / tot) : 0}%)`;
  console.log(`| ${k} | ${rs.length} | ${Math.round(med(rs.map((r) => r.readyMs)))} | ${m.longMs} | ${m.tbt} | ${pct("data")} | ${pct("derive")} | ${pct("react")} | ${pct("layout")} | ${pct("otherApp")} | ${pct("gc")} | ${pct("other")} |`);
}
