#!/usr/bin/env node
// Bare Meet lab server (#2959, #2961). Dev only, no dependencies.
// - Serves the bare page (index.html, bare.js, encoder-worker.js).
// - Signaling: GET /sig?room=R&id=a,b (Server-Sent Events, one stream may carry
//   several peer ids) and POST /sig {room, from, to, data}.
// - Logs: POST /log {run, role, ua, lines[]} appends to OUT_DIR/<run>.jsonl.
// Usage: node tools/meet-bare/server.mjs [--port 5288] [--out <dir>]
import { createServer } from "node:http";
import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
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
mkdirSync(outDir, { recursive: true });

const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/bare.js": ["bare.js", "text/javascript; charset=utf-8"],
  "/encoder-worker.js": ["encoder-worker.js", "text/javascript; charset=utf-8"],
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
