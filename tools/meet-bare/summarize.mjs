#!/usr/bin/env node
// Summarize bare Meet lab logs (#2959, #2961) as Markdown tables. Dev only.
// Usage: node tools/meet-bare/summarize.mjs <run.jsonl> [<bots.jsonl>]
import { readFileSync } from "node:fs";

const GATE_MS = (1000 / 30) * 0.4;
const read = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const median = (values) => {
  const v = values.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};

const [file, botsFile] = process.argv.slice(2);
if (!file) {
  console.error("usage: summarize.mjs <run.jsonl> [<bots.jsonl>]");
  process.exit(1);
}
const rows = read(file);
const ua = rows.find((r) => r.ua)?.ua ?? "?";
console.log(`Run \`${rows[0]?.run}\` — ${ua}\n`);
const start = rows.find((r) => r.k === "start");
if (start) console.log(`Camera: ${start.label ?? "?"} ${start.settings?.width}x${start.settings?.height} @ ${start.settings?.frameRate ?? "?"} fps\n`);
const caps = rows.find((r) => r.k === "caps");
if (caps) console.log(`Capture: page processor ${caps.mainProcessor}, worker processor ${caps.workerProcessor}\n`);

const bench = rows.filter((r) => r.k === "bench");
if (bench.length) {
  console.log(`| source | codec | rung | size | layers | encode p50 ms | p90 ms | max ms | out fps | 3 s windows over gate (${GATE_MS.toFixed(1)} ms) |`);
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const r of bench) {
    const c = r.config;
    const cfg = c?.unsupported ? " (unsupported)" : c?.codec ? ` (${c.codec}, ${c.latencyMode}, ${c.hardwareAcceleration}; hw ${c.hwAvailable ? "yes" : "no"}, sw ${c.swAvailable ? "yes" : "no"})` : "";
    console.log(`| ${r.source ?? "camera"} | ${r.codec}${cfg} | ${r.rung} | ${r.size} | ${r.sm ?? "none"} | ${r.p50} | ${r.p90} | ${r.max} | ${r.outFps} | ${Math.round((r.overGateShare ?? 0) * 100)}% |`);
  }
  console.log();
}

const variants = rows.filter((r) => r.k === "variant");
if (variants.length) {
  const events = rows.filter((r) => r.k === "event");
  const windows = variants.map((v, i) => ({ ...v, from: v.wall, to: variants[i + 1]?.wall ?? Infinity }));
  console.log("| variant | secs | camera mute events | muted s | ended s | preview 0 fps s | dark s | encoder input 0 s | encoder out stall s | frames in /s | out /s | encode p90 ms (median of 3 s windows) | windows over gate | RTP fps (all senders) | limits |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const w of windows) {
    const s = rows.filter((r) => r.k === "s" && r.v === w.v);
    const rtp = rows.filter((r) => r.k === "rtp" && r.v === w.v);
    const ev = events.filter((e) => e.wall >= w.from && e.wall < w.to);
    const frames = s.some((r) => r.enc?.length);
    const encRow = s.find((r) => r.enc?.length)?.enc ?? [];
    const p90s = s.flatMap((r) => (r.enc ?? []).map((e) => e[4])).filter((x) => x !== null);
    const over = p90s.filter((x) => x > GATE_MS).length;
    const qlr = {};
    for (const r of rtp) for (const [k, v] of Object.entries(r.qlr ?? {})) qlr[k] = (qlr[k] ?? 0) + v;
    const q = (pred) => (s.filter(pred).length / 4).toFixed(1);
    console.log(
      [
        `${w.v} ${w.name}`,
        (s.length / 4).toFixed(0),
        ev.filter((e) => e.what === "camera-mute" || e.what === "clone-mute").length,
        q((r) => r.cam?.[1] === true),
        q((r) => r.cam?.[0] !== "live"),
        q((r) => r.shown === 0),
        q((r) => r.lumaPreview !== null && r.lumaPreview < 16),
        frames ? q((r) => r.fin === 0) : "-",
        frames ? q((r) => (r.enc ?? []).some((e) => e[1] > 0 && e[2] === 0)) : "-",
        frames ? median(s.map((r) => (r.fin ?? 0) * 4)) : "-",
        frames ? encRow.map((e, i) => `${e[0]} ${median(s.map((r) => (r.enc?.[i]?.[2] ?? 0) * 4))}`).join(", ") : "-",
        frames ? encRow.map((_, i) => `${median(s.map((r) => r.enc?.[i]?.[4]).filter((x) => x != null))}`).join(", ") : "-",
        frames ? `${p90s.length ? Math.round((over / p90s.length) * 100) : 0}%` : "-",
        median(rtp.map((r) => r.fps)),
        Object.entries(qlr).map(([k, v]) => `${k} ${v}`).join(" "),
      ].join(" | ").replace(/^/, "| ") + " |",
    );
  }
  console.log();
  const notable = events.filter((e) => /mute|ended|error|fatal|reader|unsupported|visibility|pagehide/.test(e.what));
  if (notable.length) {
    console.log("Events:\n");
    const t0 = variants[0].wall;
    for (const e of notable.slice(0, 60)) console.log(`- +${((e.wall - t0) / 1000).toFixed(1)} s ${e.what} ${e.track ? JSON.stringify(e.track) : ""} ${e.message ?? e.state ?? ""}`);
    console.log();
  }
  if (botsFile) {
    const bots = read(botsFile).filter((r) => r.k === "bots");
    console.log("| variant | bot | RTP decoded fps (median) | frames fps (median) |");
    console.log("|---|---|---|---|");
    for (const w of windows) {
      const inside = bots.filter((r) => r.wall >= w.from + 5000 && r.wall < Math.min(w.to, w.from + 1e9));
      const ids = [...new Set(inside.flatMap((r) => r.rows.map((x) => x[0])))].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
      for (const id of ids) {
        const mine = inside.flatMap((r) => r.rows.filter((x) => x[0] === id));
        console.log(`| ${w.v} | ${id} | ${median(mine.map((x) => x[2]))} | ${median(mine.map((x) => x[4]))} |`);
      }
    }
    console.log();
  }
}
