// Spike only. Question 4 (short): Yjs over a partial mesh. Every browser has 3-4
// neighbours; updates travel as signed envelopes, flooded with de-duplication,
// out of order (no per-link ordering, jitter) and over several paths. A periodic
// state-vector exchange repairs dropped frames. Checks that every peer ends with
// the same accepted set and the same text, also with one peer forging envelopes.
//   node gossip-sim.mjs [out.json]
import fs from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { Sim, Y } from "./sim.mjs";

const SEEDS = Number(process.env.SEEDS ?? 5);

function clientIdOf(thumbprint, n) {
  // clientID = first 32 bits of SHA-256(thumbprint || n); Yjs wants a uint32 (top bit cleared to stay a small int).
  return createHash("sha256").update(thumbprint).update(String(n)).digest().readUInt32BE(0) >>> 1;
}

function graph(sim, n, degree) {
  // Ring (connected) plus random chords until each node has about `degree` neighbours.
  const adj = Array.from({ length: n }, () => new Set());
  const link = (a, b) => { if (a !== b) { adj[a].add(b); adj[b].add(a); } };
  for (let i = 0; i < n; i++) link(i, (i + 1) % n);
  let guard = 0;
  while (adj.some((s) => s.size < degree) && guard++ < 10000) {
    const a = Math.floor(sim.random() * n), b = Math.floor(sim.random() * n);
    if (adj[a].size < degree + 1 && adj[b].size < degree + 1) link(a, b);
  }
  return adj.map((s) => [...s]);
}

function run({ n, degree, typists, seconds, drop, jitter, forger, seed }) {
  const sim = new Sim(seed);
  const adj = graph(sim, n, degree);
  const peers = adj.map((nb, i) => {
    const thumb = `thumb-${i}`;
    const doc = new Y.Doc();
    doc.clientID = clientIdOf(thumb, 0);
    return { i, nb, doc, thumb, seen: new Set(), accepted: new Set(), verifies: 0, rejected: 0 };
  });
  const owner = new Map(peers.map((p) => [p.doc.clientID, p.thumb])); // the roster binds clientID to a key
  let frames = 0, dupes = 0, bytes = 0;
  const deliver = (from, to, env) => {
    frames++; bytes += env.u.byteLength + 96;
    if (sim.random() < drop) return;
    // No per-link order: every frame has its own delay, so frames overtake each other.
    sim.after(sim.uniform(10, 10 + jitter), () => receive(peers[to], from, env));
  };
  const receive = (p, from, env) => {
    if (p.seen.has(env.id)) { dupes++; return; }
    p.seen.add(env.id);
    p.verifies++;
    // Signature check stand-in: the envelope's key must be the one the roster binds to its author.
    if (owner.get(env.author) !== env.key) { p.rejected++; return; }
    p.accepted.add(env.id);
    Y.applyUpdate(p.doc, env.u, "gossip");
    for (const nb of p.nb) if (nb !== from) deliver(p.i, nb, env);
  };
  let seq = 0;
  const publish = (p, u, forged = false) => {
    const env = { id: `${p.i}:${seq++}`, author: forged ? peers[0].doc.clientID : p.doc.clientID, key: p.thumb, u };
    p.seen.add(env.id);
    if (!forged) p.accepted.add(env.id);
    for (const nb of p.nb) deliver(p.i, nb, env);
  };
  for (const p of peers) p.doc.on("update", (u, origin) => { if (origin !== "gossip" && origin !== "repair") publish(p, u); });
  // Anti-entropy: every 5 s each peer sends its state vector to one neighbour, which answers with the diff.
  const repair = () => {
    for (const p of peers) {
      const nb = peers[p.nb[Math.floor(sim.random() * p.nb.length)]];
      const diff = Y.encodeStateAsUpdate(nb.doc, Y.encodeStateVector(p.doc));
      if (diff.byteLength > 2) { frames++; bytes += diff.byteLength; Y.applyUpdate(p.doc, diff, "repair"); }
    }
    sim.after(5000, repair);
  };
  sim.after(5000, repair);
  const T = seconds * 1000;
  for (let k = 0; k < typists; k++) {
    const p = peers[(k * 7) % n];
    for (let t = 0; t < T; t += 200) sim.after(t, () => { const tx = p.doc.getText("t"); tx.insert(Math.floor(sim.random() * (tx.length + 1)), "x"); });
  }
  if (forger) for (let t = 0; t < T; t += 1000) sim.after(t, () => publish(peers[n - 1], Y.encodeStateAsUpdate(new Y.Doc()), true));
  // Convergence: first moment after typing stops when every peer holds the same text.
  let convergedAt = null;
  const check = () => {
    const ref = peers[0].doc.getText("t").toString();
    if (peers.every((p) => p.doc.getText("t").toString() === ref && !p.doc.store.pendingStructs)) convergedAt = sim.now - T;
    else sim.after(50, check);
  };
  sim.after(T, check);
  sim.runUntil(T + 60000);
  const pendingMax = Math.max(...peers.map((p) => (p.doc.store.pendingStructs ? 1 : 0)));
  const sets = new Set(peers.map((p) => [...p.accepted].filter((id) => !id.startsWith(`${n - 1}:`) || !forger).sort().join()));
  const updates = seq;
  return {
    n, degree, typists, drop, jitter, forger, convergedAfterMs: convergedAt, pendingAtEnd: pendingMax,
    sameAcceptedSet: sets.size === 1, rejectedForged: peers.reduce((a, p) => a + p.rejected, 0),
    framesPerUpdate: +(frames / updates).toFixed(1), duplicatesPerUpdate: +(dupes / updates).toFixed(1),
    verifiesPerPeerPerSec: +(peers.reduce((a, p) => a + p.verifies, 0) / n / seconds).toFixed(1),
  };
}

async function cryptoCost() {
  // Node's WebCrypto (OpenSSL); the browser numbers come from run-relay.mjs (BoringSSL).
  const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const data = new Uint8Array(40); // one keystroke update is about 20-40 bytes
  const it = 2000;
  let t = performance.now();
  let sig;
  for (let i = 0; i < it; i++) sig = await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, data);
  const sign = (performance.now() - t) / it;
  t = performance.now();
  for (let i = 0; i < it; i++) await webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, sig, data);
  return { signMs: +sign.toFixed(4), verifyMs: +((performance.now() - t) / it).toFixed(4) };
}

const rows = [];
for (const cfg of [
  { n: 20, degree: 3, typists: 3, drop: 0, jitter: 80 },
  { n: 20, degree: 4, typists: 3, drop: 0, jitter: 80 },
  { n: 30, degree: 3, typists: 5, drop: 0, jitter: 200 },
  { n: 20, degree: 3, typists: 3, drop: 0.05, jitter: 200 },
  { n: 20, degree: 3, typists: 3, drop: 0, jitter: 80, forger: true },
]) {
  for (let s = 0; s < SEEDS; s++) rows.push(run({ ...cfg, seconds: 30, seed: 500 + s }));
  console.log(JSON.stringify(rows.slice(-SEEDS).map((r) => [r.convergedAfterMs, r.sameAcceptedSet, r.framesPerUpdate, r.rejectedForged])), JSON.stringify(cfg));
}
const crypto = await cryptoCost();
console.log("node crypto", crypto);
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ crypto, rows }, null, 2));
