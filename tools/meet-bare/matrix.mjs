#!/usr/bin/env node
// Route matrix on the bare lab (dev only): many short cells per phone instead
// of long runs. Each cell: one phone sends its camera to N viewers (headless
// bots on this Mac) by one route, ~10 s settle then judged; one row per cell.
//
// Routes
//   mesh    RTP to every viewer (the phone encodes per viewer)
//   tree    frames (encoded once) to R relays; the relays forward the frames
//           unchanged to the other viewers (fan-out split evenly)
//   hybrid  frames to R relays, each forwarding to `fanout` viewers; RTP to the rest
// Dimensions: codec (vp8/vp9/h264), rung (180/360/540), viewers (4–15),
// relays (1–3), tiles (every viewer sends 180p back, or off), and one cell
// where a relay leaves mid-cell (the phone hands its children to the other
// relay: a plain stand-in for the app's planRelayTree).
// Plan: one factor at a time around the baseline (mesh, vp8, 180p, 9 viewers,
// tiles on), in random order, with the baseline again every 8 cells for heat
// drift. Every relay runs in its own headless Chrome (CPU and upload apart).
// Frames and RTP carry send times (?hdr=16, ?stamp=1): viewers log latency.
//
// Usage: node tools/meet-bare/matrix.mjs --device a06m --results <dir>
//          [--queues <dir>] [--secs 45] [--warm 10] [--seed 1] [--port 5288]
//          [--room mx] [--thermal <phone thermal jsonl>] [--cells <id,id>] [--mac] [--phase receive|routes]
// The phone opens: http://<lab>/?role=queue&device=<device>&room=<room>&max=15&hdr=16&stamp=1
// --mac starts that page itself in a visible Chrome for Testing with a fake camera.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const device = arg("--device", "a06m");
const resultsDir = arg("--results", join(here, "out"));
const queueFile = join(arg("--queues", join(here, "queues")), `${device}.json`);
const outDir = join(here, "out");
const secs = Number(arg("--secs", 45));
const warm = Number(arg("--warm", 10));
const port = Number(arg("--port", 5288));
const room = arg("--room", "mx");
const thermalFile = arg("--thermal", null);
const only = arg("--cells", null)?.split(",");
let seed = Number(arg("--seed", 1));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

// ---- cells ---------------------------------------------------------------------------

const RUNG = {
  180: { rtp: { height: 180, maxBitrate: 150_000 }, frames: "r320" },
  360: { rtp: { height: 360, maxBitrate: 500_000 }, frames: "r640" },
  540: { rtp: { height: 540, maxBitrate: 1_200_000 }, frames: "r960" },
};
const FRAMES_CFG = { vp8: "vp8-rt", vp9: "ours", h264: "h264-any" };
// Receive side (the A06's first limit): incoming tile fps and size, how many
// tiles are drawn (the rest detached, track kept), and <video> vs a worker
// drawing VideoFrames to canvases. Tiles pass at >= 75% of the fps sent.
const BASE = { route: "mesh", codec: "vp8", rung: 180, viewers: 9, relays: 0, fanout: 0, tiles: true, leave: false, tileFps: 20, tileSize: 180, visible: null, render: "video", pauseHidden: false, layout: null, ui: null };
// The layout variant of the phone page (grid.js): what the user sees drives
// what each bot sends. "grid" scrolls a row every 8 s; "grid-still" does not.
const GRID = {
  grid: { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 8 },
  "grid-still": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 0 },
  // Release layout (2026-12-19): 4 full 360p/15 + 2 partial 180p/10 + the
  // prefetch row 90p/5, no speaker tile, everyone else paused at the sender.
  release: { maxTiles: 9, speaker: -1, cameraOff: [], scrollEveryS: 0, prefetch: true },
  // Why is the grid dearer than bare tiles: one factor off at a time (still).
  "grid-still-contain": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 0, fit: "contain" },
  "grid-still-plain": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 0, plain: true },
  "grid-still-nopip": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 0, pip: false },
  "grid-still-nolabels": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 0, labels: false },
  "grid-still-alloff": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 0, fit: "contain", plain: true, pip: false, labels: false },
  // Scroll time-to-first-frame fixes.
  "grid-prefetch": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 8, prefetch: true },
  "grid-avatar": { maxTiles: 7, speaker: 0, cameraOff: [2], scrollEveryS: 8, avatarUntilFrame: true },
};
// --phase grid2: the lead's follow-ups on the grid page (2026-12-18).
// The baseline (grid-still) is inserted first, every 8 cells and last.
const GRID2 = ["grid-still-contain", "grid-still-plain", "grid-still-nopip", "grid-still-nolabels", "grid-still-alloff", "grid", "grid-prefetch", "grid-avatar", "grid"];
const GRID_CLASSES = [
  { name: "speaker", fps: 15 },
  { name: "visible", fps: 15 },
  { name: "partial", fps: 10 },
];
// Wouter's phone mockup: 2-column grid, 4 full tiles (half the screen wide,
// so 360p/15), one partly visible row (2 tiles 180p/10), everyone else no
// video (paused at the sender). "speaker": the first full tile is the active
// speaker at 540p.
const LAYOUTS = {
  mockup: [
    { name: "full", count: 4, height: 360, fps: 15, maxBitrate: 500_000, css: "48vw" },
    { name: "partial", count: 2, height: 180, fps: 10, maxBitrate: 150_000, css: "48vw" },
  ],
  // Leaner variants (lead, 2026-12-18): 3 full + 2 partial; 4 full at 12 fps.
  lean3: [
    { name: "full", count: 3, height: 360, fps: 15, maxBitrate: 500_000, css: "48vw" },
    { name: "partial", count: 2, height: 180, fps: 10, maxBitrate: 150_000, css: "48vw" },
  ],
  full12: [
    { name: "full", count: 4, height: 360, fps: 12, maxBitrate: 450_000, css: "48vw" },
    { name: "partial", count: 2, height: 180, fps: 10, maxBitrate: 150_000, css: "48vw" },
  ],
  speaker: [
    { name: "speaker", count: 1, height: 540, fps: 15, maxBitrate: 1_200_000, css: "48vw" },
    { name: "full", count: 3, height: 360, fps: 15, maxBitrate: 500_000, css: "48vw" },
    { name: "partial", count: 2, height: 180, fps: 10, maxBitrate: 150_000, css: "48vw" },
  ],
};
const name = (c) =>
  `${c.route}-${c.codec}${c.recvCodec ? `-r${c.recvCodec}` : ""}-${c.rung}p-${c.viewers}v` +
  (c.relays ? `-${c.relays}r${c.route === "hybrid" ? `x${c.fanout}` : ""}` : "") +
  (c.tiles ? `-t${c.tileSize}p${c.tileFps}${c.visible ? `v${c.visible}` : ""}${c.render === "canvas" ? "c" : ""}${c.pauseHidden ? "p" : ""}${c.layout ? `-${c.layout}` : ""}${c.ui ? `-${c.ui}` : ""}` : "-notiles") +
  (c.leave ? "-leave" : "");
const sweep = [
  { route: "tree", relays: 2 },
  { route: "hybrid", relays: 2, fanout: 2 },
  { codec: "vp9" },
  { codec: "h264" },
  { rung: 360 },
  { rung: 540 },
  { viewers: 4 },
  { viewers: 6 },
  { viewers: 12 },
  { viewers: 15 },
  { route: "tree", relays: 1 },
  { route: "tree", relays: 3 },
  { tiles: false },
  { tileFps: 15 },
  { tileFps: 10 },
  { tileSize: 120 },
  { tileSize: 90 },
  { visible: 4 },
  { render: "canvas" },
  { route: "tree", relays: 2, leave: true },
].map((change) => ({ ...BASE, ...change }));
// --phase receive: the receive-side knobs at 8 and at 10 viewers (the A06
// breaks at 8 on tiles), drift baseline = the 8-viewer cell.
const RECEIVE_KNOBS = [{}, { tileFps: 15 }, { tileFps: 10 }, { tileSize: 120 }, { tileSize: 90 }, { visible: 4 }, { render: "canvas" }];
const phase = arg("--phase", "routes");
let drift = BASE;
let cells = sweep;
if (phase === "receive") {
  drift = { ...BASE, viewers: 8 };
  cells = [8, 10].flatMap((viewers) => RECEIVE_KNOBS.map((knob) => ({ ...BASE, viewers, ...knob }))).filter((c) => name(c) !== name(drift));
  // A phone shows 4–6 people at once: all drawn / 4 drawn + rest detached /
  // 4 drawn + the rest paused at the sender, at 15 fps tiles, 10–15 viewers.
  for (const viewers of [10, 12, 15]) {
    for (const knob of [{}, { visible: 4 }, { visible: 4, pauseHidden: true }]) {
      const c = { ...BASE, viewers, tileFps: 15, ...knob };
      if (!cells.some((x) => name(x) === name(c))) cells.push(c);
    }
    for (const layout of ["mockup", "speaker"]) cells.push({ ...BASE, viewers, tileFps: 15, layout });
    cells.push({ ...BASE, viewers, ui: "grid" });
  }
  cells.push({ ...BASE, viewers: 10, ui: "grid-still" });
}
// --phase codec (2026-12-19): codec round on the release route (RTP mesh) and
// the release layout, 10 and 12 peers, phone sends 360p. One factor: the
// codec, both directions (codec = what the phone sends, recvCodec = what it
// asks to receive); plus split cells (send one, receive another) for a
// per-link choice. Baseline VP8 every 4 cells, random order.
const CODEC_SET = (arg("--codecs", "vp8,h264-cb,h264-ch,vp9,av1")).split(",");
const CODEC_SPLITS = (arg("--splits", "vp8/h264-cb,h264-cb/vp8")).split(",").filter(Boolean).map((x) => x.split("/"));
if (phase === "codec") {
  const at = (viewers, send, recv) => ({ ...BASE, rung: 360, viewers, codec: send, recvCodec: recv, ui: "release" });
  drift = null;
  cells = [10, 12].flatMap((viewers) => [
    ...CODEC_SET.filter((x) => x !== "vp8").map((x) => at(viewers, x, x)),
    ...CODEC_SPLITS.map(([send, recv]) => at(viewers, send, recv)),
  ]);
}
const codecBase = (viewers) => ({ ...BASE, rung: 360, viewers, codec: "vp8", recvCodec: "vp8", ui: "release" });
const fixedOrder = phase === "grid2" || phase === "lean";
if (phase === "lean") {
  cells = [12, 15].flatMap((viewers) => ["lean3", "full12"].map((layout) => ({ ...BASE, viewers, tileFps: 15, layout })));
}
if (fixedOrder) drift = phase === "grid2" ? { ...BASE, viewers: 10, ui: "grid-still" } : null;
if (phase === "grid2") {
  // Fixed order, grid-still repeated mid-way as the heat check; at 10 viewers,
  // plus the 15-viewer speaker cell that failed to connect in the receive run.
  // Then the target layout again from cool: mockup and 4-drawn-rest-paused at 12 and 15.
  cells = [
    ...GRID2.map((ui) => ({ ...BASE, viewers: 10, ui })),
    ...[12, 15].flatMap((viewers) => [
      { ...BASE, viewers, tileFps: 15, layout: "mockup" },
      { ...BASE, viewers, tileFps: 15, visible: 4, pauseHidden: true },
    ]),
    { ...BASE, viewers: 15, tileFps: 15, layout: "speaker" },
  ];
}
if (only) cells = only.map((id) => [BASE, ...sweep, ...cells].find((c) => name(c) === id)).filter(Boolean);
// Random order, the baseline first, every 8 cells and last.
for (let i = fixedOrder ? 0 : cells.length - 1; i > 0; i -= 1) {
  const j = Math.floor(rand() * (i + 1));
  [cells[i], cells[j]] = [cells[j], cells[i]];
}
const plan = [];
const every = phase === "codec" ? 4 : 8;
const driftFor = (c) => (phase === "codec" ? codecBase(c?.viewers ?? 10) : drift ?? cells[0]);
cells.forEach((c, i) => {
  if (i % every === 0 && !only) plan.push(driftFor(c));
  plan.push(c);
});
if (!only) plan.push(driftFor(cells.at(-1)));
if (args.includes("--dry")) {
  console.log(plan.map((c, i) => `${i + 1} ${name(c)}`).join("\n"));
  process.exit(0);
}

/** Bot layout and the phone's queue item for one cell. */
function layout(c) {
  const ids = Array.from({ length: c.viewers }, (_, i) => `bot${i + 1}`);
  const relays = ids.slice(0, c.relays);
  const rest = ids.slice(c.relays);
  const tree = Object.fromEntries(relays.map((r) => [r, []]));
  let direct = [];
  if (c.route === "mesh") direct = ids;
  else if (c.route === "tree") rest.forEach((id, i) => tree[relays[i % relays.length]].push(id));
  else {
    const viaRelay = rest.slice(rest.length - c.relays * c.fanout);
    direct = rest.slice(0, rest.length - c.relays * c.fanout);
    viaRelay.forEach((id, i) => tree[relays[i % relays.length]].push(id));
  }
  const peers = c.route === "mesh" ? c.viewers : c.relays + direct.length;
  const item = {
    kind: "call",
    warm,
    secs,
    peers,
    needPeers: ids.slice(0, peers),
    rtpCodec: c.codec,
    ...(c.recvCodec ? { recvCodec: c.recvCodec } : {}),
    ...(direct.length ? { rtp: RUNG[c.rung].rtp } : {}),
    ...(c.relays ? { frames: { to: c.relays, cfg: FRAMES_CFG[c.codec], rungs: [RUNG[c.rung].frames] }, tree } : {}),
    ...(c.tiles
      ? { recv: { count: c.viewers, height: c.tileSize, maxBitrate: Math.round((150_000 * c.tileSize * c.tileSize) / (180 * 180)), fps: c.tileFps, visible: c.visible ?? c.viewers, render: c.render, pauseHidden: c.pauseHidden, ...(c.layout ? { layout: LAYOUTS[c.layout] } : {}), ...(c.ui ? { ui: "grid", grid: GRID[c.ui] } : {}) } }
      : {}),
  };
  return { relays, leaves: rest.filter((id) => !relays.includes(id)).concat(c.route === "mesh" ? relays : []), tree, item };
}

// ---- processes -----------------------------------------------------------------------

const COMMON = "hdr=16&stamp=1";
function startBots(label, ids, query) {
  return spawn(process.execPath, [join(here, "bots.mjs"), "--port", String(port), "--room", room, "--n", String(ids.length), "--label", label, "--query", `ids=${ids.join(",")}&${COMMON}${query ? `&${query}` : ""}`], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}
function stopAll(children) {
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
}
function treeCpu(rootPid) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,%cpu="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  const cpu = new Map(rows.map(([pid, , c]) => [pid, c]));
  let total = 0;
  const stack = [rootPid];
  while (stack.length) {
    const pid = stack.pop();
    total += cpu.get(pid) ?? 0;
    stack.push(...(kids.get(pid) ?? []));
  }
  return Math.round(total);
}
function startMacSender() {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const build = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))[0];
  const chrome = join(cache, build, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
  const url = `http://127.0.0.1:${port}/?role=queue&device=${device}&room=${room}&max=15&${COMMON}&auto=1`;
  return spawn(chrome, [
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "meet-bare-mx-"))}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-features=WebRtcHideLocalIpsWithMdns",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--window-size=700,700",
    url,
  ], { stdio: "ignore" });
}

// ---- reading results --------------------------------------------------------------------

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
// Watchdog (--adb): no result within warm + secs + 3 min → screenshot,
// reopen the page, tap Start, wait once more; then give up on the cell.
async function resultFor(id) {
  const serial = arg("--adb", null);
  const limit = (warm + secs + 180) * 1000;
  for (let attempt = 0; attempt < (serial ? 2 : 1); attempt += 1) {
    const start = Date.now();
    while (Date.now() - start < limit) {
      const row = readJsonl(join(resultsDir, "results.jsonl")).reverse().find((r) => r.device === device && r.id === id);
      if (row) return row;
      await sleep(2000);
    }
    if (!serial) {
      console.log(`  ${id}: no result after ${Math.round(limit / 1000)}s; skipping`);
      return null;
    }
    const shot = join(outDir, `stuck-${id}-${attempt + 1}.png`);
    try {
      writeFileSync(shot, execFileSync("adb", ["-s", serial, "exec-out", "screencap", "-p"], { maxBuffer: 32 << 20 }));
    } catch {}
    console.log(`  ${id}: no result after ${Math.round(limit / 1000)}s (screenshot ${shot}); ${attempt === 0 ? "reopening the page" : "skipping"}`);
    if (attempt === 0) await reopenPage(serial);
  }
  return null;
}
async function reopenPage(serial) {
  execFileSync("adb", ["-s", serial, "shell", "am", "force-stop", "com.android.chrome"]);
  await sleep(2000);
  const url = `http://localhost:${port}/?role=queue&device=${device}&room=${room}&max=15&${COMMON}`;
  execFileSync("adb", ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `'${url}'`, "com.android.chrome"]);
  // Tap Start three times, 6 s apart: the first tap after a load often only
  // wakes the page; a tap on a started page lands on the camera preview.
  for (let i = 0; i < 3; i += 1) {
    await sleep(6000);
    execFileSync("adb", ["-s", serial, "shell", "input", "tap", "92", "358"]);
  }
  await sleep(4000);
}


/** Viewer side of one cell from the bot logs (label prefix `mx<seq>-`). */
function viewers(prefix, from, to, killAt, orphans) {
  const files = readdirSync(outDir).filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl"));
  const rtpFps = [];
  const relayFps = [];
  const leafFps = [];
  const latRtp = [];
  const latRelay = [];
  const latLeaf = [];
  const fwdKbps = [];
  const backFps = [];
  const zeroRun = new Map(); // viewer → [current run, longest run] in rows (~1 s)
  const allZeroRows = new Map(); // file:wall → [zero count, total]
  const orphanSeconds = new Map();
  for (const file of files) {
    const isRelay = !file.includes("-leaves-");
    const rows = readJsonl(join(outDir, file)).filter((x) => x.k === "bots" && x.wall >= from && x.wall <= to);
    const active = new Set();
    for (const row of rows) for (const p of row.rows) if ((p[7] ?? 0) > 0 || (p[2] ?? 0) > 0) active.add(p[0]);
    for (const row of rows) {
      for (const p of row.rows) {
        if (isRelay && p[13] != null) fwdKbps.push(p[13]);
        if (!p[0].endsWith("r") && typeof p[14] === "number" && p[14] > 0) backFps.push(p[14]);
        const viaRelay = p[0].endsWith("r");
        if (orphans && viaRelay && orphans.includes(p[0].slice(0, -1)) && row.wall >= killAt) {
          orphanSeconds.set(p[0], [...(orphanSeconds.get(p[0]) ?? []), { wall: row.wall, fps: p[7] ?? 0 }]);
        }
        if (!active.has(p[0])) continue;
        const fps = viaRelay || isRelay ? (p[7] ?? 0) : (p[2] ?? 0);
        const run = zeroRun.get(p[0]) ?? [0, 0];
        run[0] = fps === 0 ? run[0] + 1 : 0;
        run[1] = Math.max(run[1], run[0]);
        zeroRun.set(p[0], run);
        const key = `${file}:${row.wall}`;
        const all = allZeroRows.get(key) ?? [0, 0];
        all[0] += fps === 0 ? 1 : 0;
        all[1] += 1;
        allZeroRows.set(key, all);
        if (viaRelay) {
          leafFps.push(fps);
          if (p[8] != null) latLeaf.push(p[8]);
        } else if (isRelay) {
          relayFps.push(fps);
          if (p[8] != null) latRelay.push(p[8]);
        } else {
          rtpFps.push(fps);
          if (p[10] != null) latRtp.push(p[10] + (p[12] ?? 0));
        }
      }
    }
  }
  let recovery = null;
  let orphanFreezeS = null;
  if (orphans) {
    const times = [];
    orphanFreezeS = 0;
    for (const list of orphanSeconds.values()) {
      list.sort((a, b) => a.wall - b.wall);
      orphanFreezeS += list.filter((x) => x.fps === 0).length;
      const firstZero = list.findIndex((x) => x.fps === 0);
      const back = list.findIndex((x, i) => i > firstZero && firstZero >= 0 && x.fps > 0);
      times.push(back >= 0 ? (list[back].wall - killAt) / 1000 : null);
    }
    recovery = times.some((t) => t == null) ? `not all back (${times.filter((t) => t != null).length}/${times.length})` : Math.round(Math.max(...times) * 10) / 10;
  }
  return {
    rtpFps: pct(rtpFps, 0.5),
    relayFps: pct(relayFps, 0.5),
    viaRelayFps: pct(leafFps, 0.5),
    // Longest freeze of any one viewer (s), and seconds in which every viewer
    // of a page was frozen at once (points at the sender, not the viewers).
    viewerFreezeS: Math.max(0, ...[...zeroRun.values()].map((r) => r[1])),
    allFrozenS: [...allZeroRows.values()].filter(([z, n]) => n > 1 && z === n).length,
    latRtp: latRtp.length ? `${pct(latRtp, 0.5)}/${pct(latRtp, 0.9)}` : null,
    latRelay: latRelay.length ? `${pct(latRelay, 0.5)}/${pct(latRelay, 0.9)}` : null,
    latViaRelay: latLeaf.length ? `${pct(latLeaf, 0.5)}/${pct(latLeaf, 0.9)}` : null,
    relayUpKbps: pct(fwdKbps, 0.5),
    sentTileFps: pct(backFps, 0.5),
    orphanRecoveryS: recovery,
    orphanFreezeS,
  };
}

function thermalOf(from, to) {
  const t = thermalFile ? readJsonl(thermalFile).filter((x) => x.wall >= from && x.wall <= to) : [];
  if (!t.length) return {};
  return { thermalMax: Math.max(...t.map((x) => x.thermalStatus ?? 0)), batteryC: `${t[0].batteryC}→${t.at(-1).batteryC}`, load1: Math.max(...t.map((x) => x.load1 ?? 0)) };
}

// ---- run -----------------------------------------------------------------------------

const COLUMNS = [
  "time", "seq", "cell", "route", "codec", "rung", "viewers", "relays", "fanout", "tiles", "leave",
  "encMsPerS", "encFramesMsPerS", "rAF", "uploadKbps", "sendFpsP10", "cpuLimitedPct", "rtpCodecUsed", "phoneTileFps", "decodeFpsShown", "decodeFpsHidden", "recvDecoder", "recvCodecUsed", "decodeMsPerFrame", "encPowerEfficient", "qlrSplit", "longTasks", "longTaskMsPerS", "recvFpsByClass", "tileFirstFrameMs", "tileFirstFrameSplit", "tileUpgradeMs", "recvKbps", "sentTileFps", "tileRatio", "tilesPass", "phoneTileFreezeMaxS",
  "rtpFps", "relayFps", "viaRelayFps", "viewerFreezeS", "allFrozenS", "latRtp", "latRelay", "latViaRelay",
  "relayCpu", "relayUpKbps", "orphanRecoveryS", "orphanFreezeS", "thermalMax", "batteryC", "load1", "peersConnected", "error",
];
const md = join(resultsDir, `matrix-${device}.md`);
const jsonl = join(resultsDir, `matrix-${device}.jsonl`);
if (!existsSync(md)) appendFileSync(md, `| ${COLUMNS.join(" | ")} |\n|${COLUMNS.map(() => "---").join("|")}|\n`);

const queue = [];
writeFileSync(queueFile, "[]\n");
const mac = args.includes("--mac") ? startMacSender() : null;
console.log(`${plan.length} cells for ${device}; phone page: /?role=queue&device=${device}&room=${room}&max=15&${COMMON}`);
let children = [];
// --cool: before each cell, wait (up to 40 min) until the phone's thermal
// status (last line of --thermal) is 0 AND the battery is at most --cool-c
// (default 31 °C): thermal status alone drops back within seconds while the
// phone is still hot.
const cool = args.includes("--cool");
let opened = false;
// Ids carry a run tag so a rerun never picks up an older run's result row.
const runTag = Date.now().toString(36).slice(-4);
async function waitCool(label) {
  if (!cool || !thermalFile) return null;
  const start = Date.now();
  const maxC = Number(arg("--cool-c", 31));
  const isCool = (last) => last && last.thermalStatus === 0 && last.batteryC <= maxC && Date.now() - last.wall < 30_000;
  const hot = () => !isCool(readJsonl(thermalFile).at(-1));
  // --adb <serial>: close Chrome while cooling (camera off), reopen the
  // phone page and tap Start afterwards. Screen stays on (no lock).
  const serial = arg("--adb", null);
  const wasHot = hot();
  if (serial && wasHot) execFileSync("adb", ["-s", serial, "shell", "am", "force-stop", "com.android.chrome"]);
  for (;;) {
    if (isCool(readJsonl(thermalFile).at(-1))) break;
    if (Date.now() - start > 40 * 60_000) break;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  // Reopen after cooling, and always before the first cell (a fresh page).
  if (serial && (wasHot || !opened)) await reopenPage(serial);
  opened = true;
  const waited = Math.round((Date.now() - start) / 1000);
  const at = readJsonl(thermalFile).at(-1);
  console.log(`  ${label}: start thermal ${at?.thermalStatus} battery ${at?.batteryC} °C after ${waited}s cooling${hot() ? " (NOT cool: gave up)" : ""}`);
  return waited;
}
for (const [seq, c] of plan.entries()) {
  await waitCool(name(c));
  const cell = name(c);
  const { relays, leaves, tree, item } = layout(c);
  stopAll(children);
  await sleep(2500);
  const prefix = `mx${seq + 1}-`;
  children = [startBots(`${prefix}leaves`, leaves, c.relays ? "leaf=1" : "")];
  const relayProcs = relays.map((r) => ({ id: r, child: startBots(`${prefix}${r}`, [r], tree[r].length ? `relayTo=${tree[r].join(",")}` : "") }));
  children.push(...relayProcs.map((r) => r.child));
  await sleep(3000);
  const id = `mx${runTag}-${seq + 1}-${cell}`;
  queue.push({ id, ...item });
  writeFileSync(queueFile, JSON.stringify(queue, null, 2) + "\n");
  const cpu = new Map(relayProcs.map((r) => [r.id, []]));
  const cpuTimer = setInterval(() => {
    for (const r of relayProcs) if (r.child.exitCode === null) cpu.get(r.id).push(treeCpu(r.child.pid));
  }, 5000);
  let killAt = null;
  if (c.leave) {
    // The first relay leaves about halfway through the judged part.
    void (async () => {
      // Wait for the phone's own "item started" line (its logs arrive every 5 s), then half the judged part.
      let started = null;
      while (!started) {
        const logs = readdirSync(outDir).filter((f) => f.startsWith("queue-") && f.endsWith(".jsonl"));
        for (const f of logs) {
          const hit = readJsonl(join(outDir, f)).find((x) => x.k === "variant" && x.v === id);
          if (hit) started = hit.wall;
        }
        if (!started) await sleep(2000);
      }
      await sleep(Math.max(0, started + (warm + secs / 2) * 1000 - Date.now()));
      killAt = Date.now();
      relayProcs[0].child.kill("SIGTERM");
      console.log(`  ${cell}: relay ${relayProcs[0].id} left`);
    })();
  }
  const row = await resultFor(id);
  clearInterval(cpuTimer);
  if (!row) {
    appendFileSync(jsonl, JSON.stringify({ time: new Date().toISOString().slice(0, 19), seq: seq + 1, cell, error: "no result (skipped by watchdog)" }) + "\n");
    console.log(`${seq + 1}/${plan.length} ${cell}: SKIPPED (no result)`);
    queue.splice(queue.findIndex((q) => q.id === id), 1);
    writeFileSync(queueFile, JSON.stringify(queue, null, 2) + "\n");
    continue;
  }
  const from = Number(row.startedAt) + warm * 1000;
  const to = Number(row.endedAt);
  const v = viewers(prefix, from, to, killAt, c.leave ? tree[relays[0]] : null);
  const relayCpu = relayProcs.map((r) => `${r.id}:${pct(cpu.get(r.id), 0.5) ?? "-"}%`).join(" ");
  const out = {
    time: new Date().toISOString().slice(0, 19),
    seq: seq + 1,
    cell,
    ...c,
    encMsPerS: (Number(row.encMsPerSecRtp) || 0) + (Number(row.encMsPerSecFrames) || 0),
    encFramesMsPerS: row.encMsPerSecFrames,
    rAF: row.pageFps,
    uploadKbps: row.uploadKbps,
    sendFpsP10: row.rtpFpsP10,
    cpuLimitedPct: row.cpuLimitedPct,
    rtpCodecUsed: row.rtpCodecUsed,
    recvDecoder: row.recvDecoder,
    recvCodecUsed: row.recvCodecUsed,
    decodeMsPerFrame: row.decodeMsPerFrame,
    encPowerEfficient: row.encPowerEfficient,
    encoderImpl: row.rtpEncoder,
    encMsPerFrame: row.rtpEncMs,
    qlrSplit: row.qlrSplit,
    longTasks: row.longTasks,
    longTaskMsPerS: row.longTaskMsPerS,
    phoneTileFps: row.recvFps,
    phoneTileFreezeMaxS: row.recvMaxFreezeS,
    decodeFpsShown: row.decodeFpsShown,
    decodeFpsHidden: row.decodeFpsHidden,
    recvFpsByClass: row.recvFpsByClass,
    tileFirstFrameMs: row.tileFirstFrameMs,
    tileFirstFrameSplit: row.tileFirstFrameSplit,
    tileUpgradeMs: row.tileUpgradeMs,
    recvKbps: row.recvKbps,
    ...v,
    tileRatio: v.sentTileFps && row.recvFps != null ? Math.round((Number(row.recvFps) / v.sentTileFps) * 100) / 100 : null,
    tilesPass: c.layout || c.ui
      ? (c.ui ? GRID_CLASSES.filter((x) => GRID[c.ui].speaker !== -1 || x.name !== "speaker") : LAYOUTS[c.layout]).every((spec) => {
          const got = Number((String(row.recvFpsByClass ?? "").match(new RegExp(`${spec.name}:([0-9.]+)`)) ?? [])[1]);
          return !Number.isNaN(got) && got >= 0.75 * spec.fps;
        }) && Number(row.recvMaxFreezeS ?? 0) <= 2
      : v.sentTileFps && row.recvFps != null ? Number(row.recvFps) >= 0.75 * v.sentTileFps && Number(row.recvMaxFreezeS ?? 0) <= 2 : null,
    relayCpu,
    ...thermalOf(Number(row.startedAt), to),
    peersConnected: row.peersConnected,
    error: row.error,
  };
  appendFileSync(jsonl, JSON.stringify(out) + "\n");
  appendFileSync(md, `| ${COLUMNS.map((k) => String(out[k] ?? "").replace(/\|/g, "/")).join(" | ")} |\n`);
  console.log(
    `${seq + 1}/${plan.length} ${cell}: enc ${out.encMsPerS} ms/s, rAF ${out.rAF}, up ${out.uploadKbps} kbps, send p10 ${out.sendFpsP10}, ` +
      `phone tiles ${c.layout || c.ui ? `by class ${out.recvFpsByClass} fps` : `${out.phoneTileFps} of ${out.sentTileFps} sent fps`} (${out.tilesPass ? "pass" : "FAIL"}) | viewers rtp ${out.rtpFps} relay ${out.relayFps} via-relay ${out.viaRelayFps} fps, freeze ${out.viewerFreezeS}s (all ${out.allFrozenS}s) | ` +
      `lat rtp ${out.latRtp} relay ${out.latRelay} via ${out.latViaRelay} | relay ${relayCpu} up ${out.relayUpKbps} kbps` +
      (c.leave ? ` | orphans back after ${out.orphanRecoveryS}s, frozen ${out.orphanFreezeS}s` : "") +
      ` | thermal ${out.thermalMax ?? "?"}`,
  );
}
stopAll(children);
mac?.kill("SIGTERM");
console.log("matrix done");
