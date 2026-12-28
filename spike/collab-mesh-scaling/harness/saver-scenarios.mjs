// Spike only. Question 2: one saver per room. Runs every scenario for both
// policies over several seeds and prints/writes the numbers.
//   node saver-scenarios.mjs [out.json]
import fs from "node:fs";
import { Sim, Mesh, Y } from "./sim.mjs";
import { SabreMock, Peer } from "./save-model.mjs";

const SEEDS = Number(process.env.SEEDS ?? 10);
const POLICIES = (process.env.POLICIES ?? "every-author,single-saver,single-saver-slow").split(",");
const KEY_MS = 200; // 5 characters a second

function room(policy, n, seed) {
  const sim = new Sim(seed);
  const mesh = new Mesh(sim);
  const server = new SabreMock(sim);
  const seedDoc = new Y.Doc();
  seedDoc.getText("t").insert(0, "Shared intro.");
  server.seed(seedDoc);
  const peers = Array.from({ length: n }, (_, i) =>
    new Peer(sim, mesh, server, `p${String(i).padStart(2, "0")}`, policy, server.state));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) mesh.connect(peers[i].id, peers[j].id);
  sim.runUntil(1000);
  server.count = { put: 0, put412: 0, put200: 0, get: 0, lost: 0 };
  return { sim, mesh, server, peers };
}

function typeBetween(sim, peer, from, to) {
  for (let t = from; t < to; t += KEY_MS) sim.after(t - sim.now, () => peer.type(String.fromCharCode(97 + Math.floor(sim.random() * 26))));
}

/** Every edit a surviving peer holds is on the server, and every surviving peer shows the server's text. */
function verdict({ server, peers }, everTyped) {
  const sdoc = server.doc();
  const ssv = Y.decodeStateVector(Y.encodeStateVector(sdoc));
  const text = sdoc.getText("t").toString();
  const alive = peers.filter((p) => p.alive);
  let missing = 0;
  for (const p of alive) for (const [c, k] of Y.decodeStateVector(Y.encodeStateVector(p.doc))) missing += Math.max(0, k - (ssv.get(c) ?? 0));
  const diverged = alive.filter((p) => p.text.toString() !== text).length;
  // Edits ever typed that are on no server: includes a crashed author's last unsent keys.
  let neverSaved = 0;
  for (const [c, k] of everTyped) neverSaved += Math.max(0, k - (ssv.get(c) ?? 0));
  return { missingOnServer: missing, divergedPeers: diverged, neverSaved, conflicts: peers.reduce((a, p) => a + p.conflictReports, 0),
    fallbackSaves: peers.reduce((a, p) => a + p.stats.fallbackSaves, 0) };
}
function everTypedOf(peers) {
  return new Map(peers.map((p) => [p.doc.clientID, Y.getState(p.doc.store, p.doc.clientID)]));
}

function perMin(count, ms) { return Object.fromEntries(Object.entries(count).map(([k, v]) => [k, +(v / (ms / 60000)).toFixed(1)])); }
function mean(rows, f) { return +(rows.reduce((a, r) => a + f(r), 0) / rows.length).toFixed(2); }
function max(rows, f) { return Math.max(...rows.map(f)); }

// --- A. volume ------------------------------------------------------------------------------
function volume(policy, n, typists, seed) {
  const r = room(policy, n, seed);
  const T = 60000, t0 = r.sim.now;
  r.peers.slice(0, typists).forEach((p, i) => typeBetween(r.sim, r.peers[(i * 3 + 1) % n] ?? p, t0, t0 + T));
  r.sim.runUntil(t0 + T + 8000);
  const counts = { ...r.server.count };
  r.sim.runUntil(t0 + T + 90000);
  return { ...perMin(counts, T + 8000), ...verdict(r, everTypedOf(r.peers)) };
}

// --- B. the saver drops away mid-change --------------------------------------------------------
function saverCrash(policy, mode, seed) {
  const r = room(policy, 5, seed);
  const [s, a, b] = r.peers; // p00 is the saver
  const t0 = r.sim.now;
  typeBetween(r.sim, a, t0, t0 + 30000);
  typeBetween(r.sim, b, t0, t0 + 30000);
  typeBetween(r.sim, s, t0, t0 + 20000);
  let crashAt = null;
  if (mode === "idle") r.sim.after(20000, () => { crashAt = r.sim.now; s.crash(); });
  else {
    // Crash the moment its next save is on the wire.
    let armed = false;
    r.sim.after(19000, () => { armed = true; });
    const orig = r.server.put.bind(r.server);
    r.server.put = (from, state, ifMatch, cb, opts = {}) => {
      if (armed && from === s.id && crashAt === null) {
        crashAt = r.sim.now;
        const o = mode === "put-applied" ? { dropReply: () => true } : { dropRequest: () => true };
        orig(from, state, ifMatch, cb, o);
        r.sim.after(1, () => s.crash());
        return;
      }
      orig(from, state, ifMatch, cb, opts);
    };
  }
  // Time until the server holds everything the survivors had at the crash.
  let durableAfter = null;
  const probe = () => {
    if (crashAt === null) return r.sim.after(100, probe);
    const target = everTypedOf([a, b]);
    const check = () => {
      const ssv = Y.decodeStateVector(Y.encodeStateVector(r.server.doc()));
      const ok = [...target].every(([c, k]) => (ssv.get(c) ?? 0) >= Math.min(k, 1e9));
      if (ok && durableAfter === null) { durableAfter = r.sim.now - crashAt; return; }
      r.sim.after(100, check);
    };
    // Only the edits up to the crash moment count.
    const snap = everTypedOf([a, b]);
    target.clear(); for (const [c, k] of snap) target.set(c, k);
    check();
  };
  probe();
  r.sim.runUntil(t0 + 120000);
  return { ...verdict(r, everTypedOf(r.peers.filter((p) => p !== s))), durableAfterCrashMs: durableAfter };
}

// --- C. two peers think they are the saver -------------------------------------------------------
function splitBrain(policy, mode, seed) {
  const r = room(policy, 6, seed);
  const t0 = r.sim.now;
  const ids = r.peers.map((p) => p.id);
  if (mode === "partition") {
    r.sim.after(5000, () => { for (const x of ids.slice(0, 3)) for (const y of ids.slice(3)) r.mesh.cut(x, y); });
  } else {
    // p01 loses only its channel to p00: p00 and p01 both elect themselves.
    r.sim.after(5000, () => r.mesh.cut(ids[0], ids[1]));
  }
  r.sim.after(25000, () => { for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) r.mesh.connect(ids[i], ids[j]); });
  for (const i of [0, 1, 3, 4]) typeBetween(r.sim, r.peers[i], t0, t0 + 30000);
  r.sim.runUntil(t0 + 38000);
  const counts = { ...r.server.count };
  r.sim.runUntil(t0 + 120000);
  return { ...perMin(counts, 38000), ...verdict(r, everTypedOf(r.peers)) };
}

// --- D. a peer edits offline and comes back -----------------------------------------------------
function offline(policy, mode, seed) {
  const r = room(policy, 5, seed);
  const t0 = r.sim.now;
  const off = r.peers[mode === "saver-offline" ? 0 : 3];
  const others = r.peers.filter((p) => p !== off);
  const goOffline = () => { off.online = false; for (const p of others) r.mesh.cut(off.id, p.id); };
  const comeBack = () => {
    off.online = true;
    // Back online: today's flushPendingSaveIfReady, then the mesh comes back.
    if (policy === "every-author" || !others.some((p) => p.alive)) off.scheduleSave(true);
    for (const p of others) if (p.alive) r.mesh.connect(off.id, p.id);
  };
  r.sim.after(10000, goOffline);
  typeBetween(r.sim, off, t0 + 12000, t0 + 40000);
  typeBetween(r.sim, others[0], t0, t0 + 40000);
  if (mode === "alone-on-return") r.sim.after(30000, () => others.forEach((p) => p.leave()));
  r.sim.after(45000, comeBack);
  r.sim.runUntil(t0 + 150000);
  return verdict(r, everTypedOf([off]));
}

// --- E. everybody closes the document within a second of the last key ------------------------
function lastOut(policy, seed) {
  const r = room(policy, 5, seed);
  const t0 = r.sim.now;
  r.peers.forEach((p) => typeBetween(r.sim, p, t0, t0 + 20000));
  const order = [...r.peers].sort(() => r.sim.random() - 0.5);
  order.forEach((p, i) => r.sim.after(20000 + i * 250, () => p.leave()));
  r.sim.runUntil(t0 + 60000);
  const v = verdict(r, everTypedOf(r.peers));
  return { neverSaved: v.neverSaved };
}

function sweep(name, fn) {
  const out = {};
  for (const policy of POLICIES) {
    const rows = Array.from({ length: SEEDS }, (_, i) => fn(policy, 1000 + i));
    const keys = Object.keys(rows[0]).filter((k) => typeof rows[0][k] === "number" || rows[0][k] === null);
    out[policy] = Object.fromEntries(keys.map((k) => [k, {
      mean: mean(rows, (r) => r[k] ?? NaN), max: max(rows, (r) => r[k] ?? -1),
    }]));
  }
  console.log(name, JSON.stringify(out));
  return out;
}

const results = { seeds: SEEDS, volume: {}, crash: {}, split: {}, offline: {}, lastOut: null };
for (const n of [2, 5, 10, 20]) for (const t of [1, 3]) {
  if (t > n) continue;
  results.volume[`${n}p-${t}typist`] = sweep(`volume ${n}p ${t}t`, (p, s) => volume(p, n, t, s));
}
for (const m of ["idle", "put-applied", "put-lost"]) results.crash[m] = sweep(`crash ${m}`, (p, s) => saverCrash(p, m, s));
for (const m of ["partition", "one-link"]) results.split[m] = sweep(`split ${m}`, (p, s) => splitBrain(p, m, s));
for (const m of ["peer-offline", "saver-offline", "alone-on-return"]) results.offline[m] = sweep(`offline ${m}`, (p, s) => offline(p, m, s));
results.lastOut = sweep("last-out", (p, s) => lastOut(p, s));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
