#!/usr/bin/env node
// Markdown table for a head-to-head run (hh.mjs). Dev only.
// Usage: node tools/meet-bare/hh-report.mjs --results <dir> --out <bots log dir> [--device a06h] [--thermal <jsonl>]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const resultsDir = arg("--results", "out");
const outDir = arg("--out", "out");
const device = arg("--device", "a06h");
const thermalFile = arg("--thermal", null);

const readJsonl = (file) =>
  existsSync(file)
    ? readFileSync(file, "utf8").trim().split("\n").flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      })
    : [];
const pct = (list, q) => {
  const v = list.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : null;
};

const runs = readJsonl(join(resultsDir, `hh-${device}.jsonl`)).filter((x) => x.row);
const thermal = thermalFile ? readJsonl(thermalFile) : [];
console.log(
  "| run | upload kbps | encode ms/s (RTP+frames) | rAF | phone tiles fps | CPU °C start→end | battery °C start→end | thermal max | battery µAh used | viewer fps p50 (frames/RTP) | viewer freeze s | latency p50/p90 ms frames | latency p50/p90 ms RTP (+jitter buf) | relay CPU % | relay upload kbps |",
);
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const run of runs) {
  const r = run.row;
  const from = Number(r.startedAt) + Number(r.warm ?? 30) * 1000;
  const to = Number(r.endedAt);
  const t = thermal.filter((x) => x.wall >= Number(r.startedAt) && x.wall <= to);
  const first = t[0];
  const last = t.at(-1);
  const used = first && last && first.chargeUah != null ? first.chargeUah - last.chargeUah : null;
  const plugged = t.some((x) => x.usb === true);
  // Viewer logs of this variant.
  const files = readdirSync(outDir).filter((f) => f.startsWith(`hh${run.variant}-`) && f.endsWith(".jsonl"));
  const rows = files.flatMap((f) => readJsonl(join(outDir, f))).filter((x) => x.k === "bots" && x.wall >= from && x.wall <= to);
  const framesFps = [];
  const rtpFps = [];
  let freezes = 0;
  const latF = [];
  const latR = [];
  const relayKbps = [];
  // A viewer id counts when it got video at all (the sender's unused links stay idle).
  const active = new Set();
  for (const row of rows) for (const p of row.rows) if ((p[7] ?? 0) > 0 || (p[2] ?? 0) > 0) active.add(`${row.run}:${p[0]}`);
  for (const row of rows) {
    for (const p of row.rows) {
      if (!active.has(`${row.run}:${p[0]}`)) continue;
      const viaFrames = p[7] != null && p[7] > 0;
      if (viaFrames) framesFps.push(p[7]);
      else if (typeof p[2] === "number" && p[2] > 0) rtpFps.push(p[2]);
      if ((p[7] ?? 0) === 0 && (p[2] ?? 0) === 0) freezes += 1;
      if (p[8] != null) latF.push(p[8], p[9]);
      if (p[10] != null) latR.push(p[10] + (p[12] ?? 0));
      if (p[13] != null) relayKbps.push(p[13]);
    }
  }
  console.log(
    `| ${run.id} | ${r.uploadKbps} | ${r.encMsPerSecRtp ?? 0}+${r.encMsPerSecFrames ?? 0} | ${r.pageFps} | ${r.recvFps} | ` +
      `${first?.cpuC ?? "?"}→${last?.cpuC ?? "?"} | ${first?.batteryC ?? "?"}→${last?.batteryC ?? "?"} | ${Math.max(0, ...t.map((x) => x.thermalStatus ?? 0))} | ` +
      `${used ?? "?"}${plugged ? " (cable in, not valid)" : ""} | ${pct(framesFps, 0.5) ?? "-"}/${pct(rtpFps, 0.5) ?? "-"} | ${freezes} | ` +
      `${pct(latF, 0.5) ?? "-"}/${pct(latF, 0.9) ?? "-"} | ${pct(latR, 0.5) ?? "-"}/${pct(latR, 0.9) ?? "-"} | ` +
      `${JSON.stringify(run.relayCpu ?? {})} | ${pct(relayKbps, 0.5) ?? "-"} |`,
  );
}
