#!/usr/bin/env node
// Bare Meet lab server (#2959, #2961). Dev only, no dependencies.
// - Serves the bare page (index.html, bare.js, encoder-worker.js).
// - Signaling: GET /sig?room=R&id=a,b (Server-Sent Events, one stream may carry
//   several peer ids) and POST /sig {room, from, to, data}.
// - Logs: POST /log {run, role, ua, lines[]} appends to OUT_DIR/<run>.jsonl.
// Usage: node tools/meet-bare/server.mjs [--port 5288] [--out <dir>]
import { createServer } from "node:http";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const port = Number(arg("--port", process.env.MEET_BARE_PORT ?? 5288));
const outDir = arg("--out", process.env.MEET_BARE_OUT ?? join(here, "out"));
// Experiment queues: <queues>/<device>.json, else <queues>/default.json.
const queueDir = arg("--queues", process.env.MEET_BARE_QUEUES ?? join(here, "queues"));
// Results table (results.csv, results.md) and per-device progress.
const resultsDir = arg("--results", process.env.MEET_BARE_RESULTS ?? outDir);
mkdirSync(outDir, { recursive: true });
mkdirSync(resultsDir, { recursive: true });

// Screen-share bench rows (?role=screen) go to screen-results.csv.
const SCREEN_COLUMNS = [
  "time", "device", "id", "path", "codec", "hint", "height", "fps", "kbpsCap", "kbps", "sentFps", "recvFps",
  "encodedHeight", "encP50", "encP90", "textPsnr", "textPsnrP10", "fullPsnr", "slideFirstMs", "slideSharpMs",
  "slideSharpMaxMs", "slideChanges", "keys", "encoder", "powerEfficient", "codecUsed", "qualityLimits", "readErrors", "error", "ua",
];

const COLUMNS = [
  "time", "device", "id", "kind", "roles", "peersConnected", "path", "cfg", "codec", "latencyMode",
  "hardwareAcceleration", "hwAvailable", "layers", "encodedSize", "encP50", "encP90", "overGatePct", "overGate20Pct", "frameBudgetMs", "overFramePct",
  "encInFps", "encOutFps", "encOutStallS", "encInputZeroS", "cameraStates", "muteEvents", "endedEvents",
  "mutedS", "previewFps", "previewZeroS", "darkS", "hiddenS", "rtpKbpsPerPeer", "rtpKbpsMax", "rtpKbpsTotal",
  "rtpFpsPerPeer", "rtpFpsP10", "rtpHeights", "rtpEncMs", "rtpEncP90", "rtpEncoder", "pageFps", "pageFpsP10", "encMsPerSecRtp", "encMsPerSecFrames", "uploadKbps", "clockOffsetMs", "framesKbpsPerRelay", "botFps", "botFreezeS", "cloneCycles", "cloneDead", "recvTiles", "recvFps", "recvFreezeS", "recvMaxFreezeS", "cpuLimitedPct", "decodeFpsShown", "decodeFpsHidden", "recvFpsByClass", "tileFirstFrameMs", "tileClassChanges", "tileFirstFrameSplit", "tileUpgradeMs", "encPowerEfficient", "qlrSplit", "recvDecoder", "recvCodecUsed", "decodeMsPerFrame", "longTasks", "longTaskMsPerS", "recvKbps",
  "qualityLimits", "error",
];

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function queueFor(device) {
  const own = join(queueDir, `${device}.json`);
  return readJson(existsSync(own) ? own : join(queueDir, "default.json"), []);
}

function progressFile(device) {
  return join(resultsDir, `progress-${device}.json`);
}

/** Bot fps over the experiment, from the newest bots log of the room. */
function botStats(roomName, summary) {
  const prefix = `bots-${safeName(roomName)}-`;
  const file = readdirSync(outDir).filter((name) => name.startsWith(prefix)).sort().pop();
  if (!file || !summary.roles) return { botFps: "", botFreezeS: "" };
  const from = summary.startedAt + (summary.warm ?? 4) * 1000;
  const rows = readFileSync(join(outDir, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => row.k === "bots" && row.wall >= from && row.wall <= summary.endedAt);
  const fps = [];
  let freezes = 0;
  [...summary.roles].forEach((role, i) => {
    if (role === "-") return;
    const id = `bot${i + 1}`;
    const values = rows
      .map((row) => row.rows.find((r) => r[0] === id))
      .filter(Boolean)
      .map((r) => (role === "f" ? r[4] : r[2]))
      .filter((v) => typeof v === "number");
    freezes += values.filter((v) => v === 0).length;
    values.sort((a, b) => a - b);
    fps.push(values.length ? values[values.length >> 1] : "?");
  });
  return { botFps: fps.join("/"), botFreezeS: freezes };
}

function cell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function appendResult(roomName, summary) {
  const screen = summary.kind === "screen";
  // Other benches (kind "codecbits", …) get their own files, columns from the row.
  const other = summary.kind === "codecbits";
  const columns = screen ? SCREEN_COLUMNS : other ? ["time", ...Object.keys(summary)] : COLUMNS;
  const row = { time: new Date().toISOString().slice(0, 19), ...summary, ...(screen || other ? {} : botStats(roomName, summary)) };
  const base = screen ? "screen-results" : other ? `${summary.kind}-results` : "results";
  const csv = join(resultsDir, `${base}.csv`);
  const md = join(resultsDir, `${base}.md`);
  // Columns changed since the file was started: keep the old file aside.
  if (existsSync(csv) && readFileSync(csv, "utf8").split("\n")[0] !== columns.join(",")) {
    const stamp = Date.now();
    renameSync(csv, join(resultsDir, `${base}-${stamp}.csv`));
    if (existsSync(md)) renameSync(md, join(resultsDir, `${base}-${stamp}.md`));
  }
  if (!existsSync(csv)) appendFileSync(csv, columns.join(",") + "\n");
  appendFileSync(csv, columns.map((c) => cell(row[c])).join(",") + "\n");
  if (!existsSync(md)) {
    appendFileSync(md, `| ${columns.join(" | ")} |\n|${columns.map(() => "---").join("|")}|\n`);
  }
  appendFileSync(md, `| ${columns.map((c) => String(row[c] ?? "").replace(/\|/g, "/")).join(" | ")} |\n`);
  appendFileSync(join(resultsDir, `${base}.jsonl`), JSON.stringify(row) + "\n");
}

const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/bare.js": ["bare.js", "text/javascript; charset=utf-8"],
  "/encoder-worker.js": ["encoder-worker.js", "text/javascript; charset=utf-8"],
  "/queue.js": ["queue.js", "text/javascript; charset=utf-8"],
  "/screen.js": ["screen.js", "text/javascript; charset=utf-8"],
  "/stamp-worker.js": ["stamp-worker.js", "text/javascript; charset=utf-8"],
  "/tile-worker.js": ["tile-worker.js", "text/javascript; charset=utf-8"],
  "/grid.js": ["grid.js", "text/javascript; charset=utf-8"],
  "/codecbits.js": ["codecbits.js", "text/javascript; charset=utf-8"],
};

/** room -> id -> SSE response */
const rooms = new Map();

function room(name) {
  if (!rooms.has(name)) rooms.set(name, new Map());
  return rooms.get(name);
}

function push(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on("data", (part) => {
      size += part.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      parts.push(part);
    });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

function safeName(value) {
  return String(value ?? "run").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

function isLocal(req) {
  const address = req.socket.remoteAddress ?? "";
  const local = address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
  return local && !req.headers["x-forwarded-for"];
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://lab");
  // The page also lives under /bare-lab/, a path no app run ever had.
  if (url.pathname === "/bare-lab") url.pathname = "/";
  else if (url.pathname.startsWith("/bare-lab/")) url.pathname = url.pathname.slice("/bare-lab".length);
  const method = req.method === "HEAD" ? "GET" : req.method;
  res.setHeader("cache-control", "no-store");
  try {
    if (method === "GET" && url.pathname === "/sw.js") {
      // A tunnel host may carry the app's service worker from an earlier run.
      // Its update check fetches this script: the new worker removes itself
      // and reloads open pages, so the bare page is served from the network.
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "clear-site-data": '"cache", "storage"' });
      res.end(
        "self.addEventListener('install', () => self.skipWaiting());\n" +
          "self.addEventListener('activate', (event) => event.waitUntil((async () => {\n" +
          "  for (const key of await caches.keys()) await caches.delete(key);\n" +
          "  await self.registration.unregister();\n" +
          "  for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);\n" +
          "})()));\n",
      );
      return;
    }
    if (method === "GET" && FILES[url.pathname]) {
      const [file, type] = FILES[url.pathname];
      // Drop what an earlier app run left on this origin (service worker, caches).
      res.writeHead(200, type.startsWith("text/html") ? { "content-type": type, "clear-site-data": '"cache", "storage"' } : { "content-type": type });
      res.end(readFileSync(join(here, file)));
      return;
    }
    if (method === "GET" && url.pathname === "/time") {
      res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end(String(Date.now()));
      return;
    }
    if (method === "GET" && url.pathname === "/sig") {
      const name = safeName(url.searchParams.get("room"));
      const ids = (url.searchParams.get("id") ?? "").split(",").map(safeName).filter(Boolean);
      const peers = room(name);
      res.writeHead(200, {
        "content-type": "text/event-stream",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      push(res, { type: "hello", ids, peers: [...peers.keys()].filter((id) => !ids.includes(id)) });
      const others = new Set([...peers.values()]);
      for (const id of ids) peers.set(id, res);
      for (const other of others) if (other !== res) push(other, { type: "join", ids });
      const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
      req.on("close", () => {
        clearInterval(ping);
        const gone = [];
        for (const id of ids) {
          if (peers.get(id) === res) {
            peers.delete(id);
            gone.push(id);
          }
        }
        if (gone.length) for (const other of new Set(peers.values())) push(other, { type: "leave", ids: gone });
      });
      return;
    }
    if (method === "POST" && url.pathname === "/sig") {
      const body = JSON.parse(await readBody(req, 256 * 1024));
      const target = room(safeName(body.room)).get(safeName(body.to));
      if (target) push(target, { type: "msg", from: body.from, to: body.to, data: body.data });
      res.writeHead(target ? 204 : 404);
      res.end();
      return;
    }
    if (method === "GET" && url.pathname === "/queue/next") {
      const device = safeName(url.searchParams.get("device"));
      // An older page skips items that need a newer lab version (the item stays open).
      const lab = Number(url.searchParams.get("lab") ?? 1);
      const queue = queueFor(device).filter((exp) => (exp.lab ?? 1) <= lab);
      const done = new Set(readJson(progressFile(device), { done: [] }).done);
      const index = queue.findIndex((exp) => !done.has(exp.id));
      const remaining = queue.filter((exp) => !done.has(exp.id)).length;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          index < 0
            ? { wait: true, retryMs: 2_000 }
            : { exp: queue[index], position: queue.length - remaining + 1, total: queue.length },
        ),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/queue/result") {
      const body = JSON.parse(await readBody(req, 256 * 1024));
      const device = safeName(body.device);
      const summary = { ...body.summary, device };
      const file = progressFile(device);
      const progress = readJson(file, { done: [] });
      if (!progress.done.includes(summary.id)) progress.done.push(summary.id);
      writeFileSync(file, JSON.stringify(progress));
      // The bots upload every 5 s: read their log a little later.
      setTimeout(() => {
        try {
          appendResult(body.room ?? "lab", summary);
        } catch (error) {
          console.error("appendResult failed:", error);
        }
      }, 6000);
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === "POST" && url.pathname === "/log") {
      const body = JSON.parse(await readBody(req));
      const file = join(outDir, `${safeName(body.run)}.jsonl`);
      const head = { run: body.run, role: body.role, ua: body.ua, final: body.final === true };
      const lines = Array.isArray(body.lines) ? body.lines : [];
      appendFileSync(file, lines.map((line) => JSON.stringify({ ...head, ...line })).join("\n") + (lines.length ? "\n" : ""));
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === "GET" && url.pathname === "/runs" && isLocal(req)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(readdirSync(outDir).filter((name) => name.endsWith(".jsonl"))));
      return;
    }
    // Anything else (an old app on a reused tunnel host calling its API):
    // tell the browser to drop that origin's storage, service worker included.
    res.writeHead(404, { "clear-site-data": '"cache", "storage"' });
    res.end();
  } catch (error) {
    res.writeHead(400);
    res.end(String(error));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`meet-bare on http://127.0.0.1:${port} (logs in ${outDir})`);
});
