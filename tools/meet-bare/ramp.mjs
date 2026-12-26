#!/usr/bin/env node
// Ceiling ramp for one phone on the bare lab (dev only). Feeds the phone's
// queue one step at a time and decides the next step from the last result:
//   up:   from --from peers, one more each step (60 s: 20 s settle, judge 40 s);
//         a step that breaks is run once more; breaking twice = break point
//   down: one fewer each step until every criterion holds again
//   hold: 3 min at that count
// First at 180p/150k per peer, then at 360p/500k, then a 3-min hold with
// frames to 2 relays at the 180p break point. Incoming tiles are 180p.
// Break criteria (fixed up front): median tile fps < 15, a tile frozen > 2 s,
// send fps per peer (p10) < 15, page rAF < 30, quality limited by CPU in
// > 50% of samples, camera mute/end or preview stalled > 2 s.
//
// Usage: node tools/meet-bare/ramp.mjs --device a06r --queues <dir> --results <dir>
//          [--from 6] [--max 20] [--thermal <a06 thermal jsonl>]
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const device = arg("--device", "a06r");
const queueFile = join(arg("--queues", "queues"), `${device}.json`);
const resultsFile = join(arg("--results", "out"), "results.jsonl");
const from = Number(arg("--from", 6));
const max = Number(arg("--max", 20));
const thermalFile = arg("--thermal", null);
const logFile = join(arg("--results", "out"), `ramp-${device}.jsonl`);

const RUNGS = [
  { name: "180", rtp: { height: 180, maxBitrate: 150_000 } },
  { name: "360", rtp: { height: 360, maxBitrate: 500_000 } },
];
const recvFor = (n) => ({ count: n, height: 180, maxBitrate: 150_000 });

const queue = [];
writeFileSync(queueFile, "[]\n");
let seq = 0;
function enqueue(item) {
  seq += 1;
  const exp = { kind: "call", warm: 20, secs: 60, ...item, id: `${item.id}-${seq}` };
  queue.push(exp);
  writeFileSync(queueFile, JSON.stringify(queue, null, 2) + "\n");
  return exp.id;
}

async function resultFor(id) {
  for (;;) {
    if (existsSync(resultsFile)) {
      for (const line of readFileSync(resultsFile, "utf8").trim().split("\n").reverse()) {
        try {
          const row = JSON.parse(line);
          if (row.device === device && row.id === id) return row;
        } catch {
          // Partial line.
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

function thermalBetween(startMs, endMs) {
  if (!thermalFile || !existsSync(thermalFile)) return null;
  const rows = readFileSync(thermalFile, "utf8").trim().split("\n").map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  }).filter((r) => r && r.wall >= startMs && r.wall <= endMs);
  if (!rows.length) return null;
  return {
    cpuC: Math.max(...rows.map((r) => r.cpuC ?? 0)),
    batteryC: Math.max(...rows.map((r) => r.batteryC ?? 0)),
    thermalStatus: Math.max(...rows.map((r) => r.thermalStatus ?? 0)),
    load1: Math.max(...rows.map((r) => r.load1 ?? 0)),
  };
}

const num = (x) => (x === "" || x == null ? null : Number(x));

/** Checks one row; returns failures, the closest criterion and a bottleneck guess. */
function judge(row, rung) {
  const m = {
    tileFps: { v: num(row.recvFps), ok: (v) => v >= 15, ratio: (v) => v / 15 },
    tileFreeze: { v: num(row.recvMaxFreezeS), ok: (v) => v <= 2, ratio: (v) => (v === 0 ? 9 : 2 / v) },
    sendFps: { v: num(row.rtpFpsP10), ok: (v) => v >= 15, ratio: (v) => v / 15 },
    pageFps: { v: num(row.pageFps), ok: (v) => v >= 30, ratio: (v) => v / 30 },
    cpuLimited: { v: num(row.cpuLimitedPct), ok: (v) => v <= 50, ratio: (v) => (v === 0 ? 9 : 50 / v) },
    camera: {
      v: (num(row.muteEvents) ?? 0) + (num(row.endedEvents) ?? 0) + ((num(row.previewZeroS) ?? 0) > 2 ? 1 : 0),
      ok: (v) => v === 0,
      ratio: (v) => (v === 0 ? 9 : 0),
    },
  };
  const fails = [];
  let closest = null;
  for (const [name, c] of Object.entries(m)) {
    if (c.v == null) continue;
    if (!c.ok(c.v)) fails.push(`${name}=${c.v}`);
    const r = c.ratio(c.v);
    if (!closest || r < closest.r) closest = { name, v: c.v, r };
  }
  const upload = num(row.rtpKbpsPerPeer) != null && num(row.rtpKbpsPerPeer) < (rung.rtp.maxBitrate / 1000) * 0.7 && !/cpu/.test(row.qualityLimits ?? "");
  let bottleneck = "none yet";
  if ((num(row.cpuLimitedPct) ?? 0) > 20 || (num(row.rtpEncP90) ?? 0) > 30) bottleneck = "encode CPU";
  else if (upload || /bandwidth/.test(row.qualityLimits ?? "")) bottleneck = "upload";
  else if ((num(row.recvFps) ?? 99) < 15 || (num(row.pageFps) ?? 99) < 30) bottleneck = "decode/render";
  if (row.thermal?.thermalStatus > 0) bottleneck += " + thermal";
  return { pass: fails.length === 0, fails, closest, bottleneck };
}

function line(text, extra = {}) {
  console.log(text);
  appendFileSync(logFile, JSON.stringify({ wall: Date.now(), text, ...extra }) + "\n");
}

async function step(id, item, rung, label) {
  const full = enqueue({ id, ...item });
  const row = await resultFor(full);
  row.thermal = thermalBetween(Number(row.startedAt), Number(row.endedAt));
  const j = judge(row, rung);
  const t = row.thermal ? ` | cpu ${row.thermal.cpuC}°C bat ${row.thermal.batteryC}°C status ${row.thermal.thermalStatus} load ${row.thermal.load1}` : "";
  line(
    `${label} ${item.peers} peers: ${j.pass ? "PASS" : `BREAK (${j.fails.join(", ")})`} | closest ${j.closest?.name}=${j.closest?.v} | ` +
      `tiles ${row.recvFps} fps, max freeze ${row.recvMaxFreezeS}s | send p10 ${row.rtpFpsP10} fps, ${row.rtpKbpsPerPeer} kbps/peer, total ${row.rtpKbpsTotal} kbps | ` +
      `enc ${row.rtpEncMs}/${row.rtpEncP90} ms (${row.rtpEncoder}) | rAF ${row.pageFps} (p10 ${row.pageFpsP10}) | cpu-limited ${row.cpuLimitedPct}% | ` +
      `peers ${row.peersConnected} | cam mutes ${row.muteEvents} previewZero ${row.previewZeroS}s | ${j.bottleneck}${t}`,
    { id: full, row, judge: j },
  );
  return { row, ...j };
}

const breakPoints = {};
for (const rung of RUNGS) {
  const base = (n, secs = 60) => ({ peers: n, secs, rtp: rung.rtp, recv: recvFor(n) });
  let n = from;
  let brokeAt = null;
  let lastFailN = null;
  // Up.
  for (;;) {
    const r = await step(`up${rung.name}-${n}`, base(n), rung, `[${rung.name}p up]`);
    if (r.pass) {
      lastFailN = null;
      if (n >= max) {
        line(`[${rung.name}p] no break up to ${max} peers (the Mac's bot limit), ceiling not reached`);
        break;
      }
      n += 1;
      continue;
    }
    if (lastFailN === n) {
      brokeAt = n;
      break;
    }
    lastFailN = n;
  }
  let holdN = n;
  if (brokeAt != null) {
    // Down.
    let down = brokeAt - 1;
    for (;;) {
      const r = await step(`down${rung.name}-${down}`, base(down), rung, `[${rung.name}p down]`);
      if (r.pass || down <= 2) break;
      down -= 1;
    }
    holdN = down;
    line(`[${rung.name}p] break point ${brokeAt}, recovers at ${down} (${brokeAt - down} step(s) down: ${brokeAt - down === 1 ? "capacity" : "heat/drift"})`);
  }
  breakPoints[rung.name] = brokeAt ?? max;
  // Confirm.
  await step(`hold${rung.name}-${holdN}`, base(holdN, 180), rung, `[${rung.name}p hold 3 min]`);
}

// Frames to 2 relays at the 180p break point, RTP 180p to the rest.
const n = breakPoints["180"];
await step(
  `frames2-${n}`,
  { peers: n, secs: 180, frames: { to: 2, cfg: "vp8-rt", rungs: ["r640"] }, rtp: RUNGS[0].rtp, recv: recvFor(n) },
  RUNGS[0],
  "[frames 2 relays + 180p RTP, hold 3 min]",
);
line("ramp done");
