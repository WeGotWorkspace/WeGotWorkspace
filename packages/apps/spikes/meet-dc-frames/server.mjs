// Spike #2567: signalling + static server for the data-channel frames harness.
// Not product code. Local only.
//
//   node server.mjs [port]          (default 47590, 127.0.0.1 only)
//
// A "room" is a set of participants that all connect to each other (mesh).
// The server also hands out the video tree: who receives the speaker's frames from whom.
//   GET  /?room=r&id=hint-1&name=Hint%201&role=speaker&relays=2   -> the participant page
//   GET  /events?room=r&id=x       -> Server-Sent Events: {t:"peers"}, {t:"signal"}, {t:"tree"}
//   POST /signal  {room, from, to, data}
//   POST /result  {room, id, ...}  -> results/<room>-<id>.json
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 47590);
const rooms = new Map(); // room -> { people: Map<id, {name, role, res}>, relays: number }

function room(name) {
  let r = rooms.get(name);
  if (!r) rooms.set(name, (r = { people: new Map(), relays: 0, order: [] }));
  return r;
}

/**
 * The video tree. The speaker sends to every relay and to direct viewers; each
 * other viewer is a child of one relay (round robin). Relays are the first
 * `relays` non-speaker participants that asked for the relay role.
 */
function tree(r) {
  const ids = r.order.filter((id) => r.people.has(id));
  const speaker = ids.find((id) => r.people.get(id).role === "speaker");
  if (!speaker) return { speaker: null, parent: {} };
  const relays = ids.filter((id) => r.people.get(id).role === "relay").slice(0, r.relays);
  const parent = {};
  let i = 0;
  for (const id of ids) {
    if (id === speaker) continue;
    if (relays.includes(id)) parent[id] = speaker;
    else if (relays.length === 0 || r.people.get(id).role === "direct") parent[id] = speaker;
    else parent[id] = relays[i++ % relays.length];
  }
  return { speaker, relays, parent };
}

function send(person, msg) {
  if (person?.res) person.res.write(`data: ${JSON.stringify(msg)}\n\n`);
}

function broadcast(r) {
  const peers = [...r.people.entries()].map(([id, p]) => ({ id, name: p.name, role: p.role }));
  const t = tree(r);
  for (const p of r.people.values()) {
    send(p, { t: "peers", peers });
    send(p, { t: "tree", ...t });
  }
}

function body(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (d) => {
      data += d;
      if (data.length > 20e6) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
  });
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript" };

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/events") {
      const r = room(url.searchParams.get("room") ?? "default");
      const id = url.searchParams.get("id");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      const person = {
        name: url.searchParams.get("name") ?? id,
        role: url.searchParams.get("role") ?? "viewer",
        res,
      };
      if (url.searchParams.get("relays")) r.relays = Number(url.searchParams.get("relays"));
      r.people.set(id, person);
      if (!r.order.includes(id)) r.order.push(id);
      req.on("close", () => {
        if (r.people.get(id) === person) r.people.delete(id);
        broadcast(r);
      });
      broadcast(r);
      return;
    }
    if (req.method === "POST" && url.pathname === "/signal") {
      const m = await body(req).catch(() => null);
      if (!m) return res.writeHead(400).end();
      send(room(m.room).people.get(m.to), { t: "signal", from: m.from, data: m.data });
      return res.end("ok");
    }
    if (req.method === "POST" && url.pathname === "/result") {
      const m = await body(req).catch(() => null);
      if (!m) return res.writeHead(400).end();
      const dir = path.join(here, "results");
      fs.mkdirSync(dir, { recursive: true });
      const name = `${m.room}-${m.id}.json`.replace(/[^A-Za-z0-9._-]/g, "_");
      fs.writeFileSync(path.join(dir, name), JSON.stringify(m, null, 1));
      return res.end("ok");
    }
    if (req.method === "POST" && url.pathname === "/relays") {
      const m = await body(req).catch(() => null);
      const r = room(m.room);
      r.relays = m.relays;
      broadcast(r);
      return res.end("ok");
    }
    let file = url.pathname === "/" ? "/client/index.html" : url.pathname;
    file = path.normalize(path.join(here, file));
    if (!file.startsWith(path.join(here, "client"))) return res.writeHead(404).end();
    fs.readFile(file, (err, data) => {
      if (err) return res.writeHead(404).end();
      res.writeHead(200, {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(data);
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/`));
