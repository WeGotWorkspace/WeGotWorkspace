// Spike only. A deterministic discrete-event loop with a seeded random source,
// so a 60 s scenario runs in milliseconds and every run can be repeated.
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../packages/apps/package.json", import.meta.url));
export const Y = require("yjs");

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Sim {
  constructor(seed = 1) {
    this.now = 0;
    this.queue = [];
    this.seq = 0;
    this.random = rng(seed);
  }
  /** Runs fn after ms of virtual time; returns a handle for cancel(). */
  after(ms, fn) {
    const ev = { at: this.now + Math.max(0, ms), seq: this.seq++, fn, dead: false };
    // Binary insert keeps the queue sorted by (at, seq).
    let lo = 0, hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const q = this.queue[mid];
      if (q.at < ev.at || (q.at === ev.at && q.seq < ev.seq)) lo = mid + 1; else hi = mid;
    }
    this.queue.splice(lo, 0, ev);
    return ev;
  }
  cancel(ev) { if (ev) ev.dead = true; }
  runUntil(t) {
    while (this.queue.length && this.queue[0].at <= t) {
      const ev = this.queue.shift();
      if (ev.dead) continue;
      this.now = ev.at;
      ev.fn();
    }
    this.now = t;
  }
  uniform(lo, hi) { return lo + (hi - lo) * this.random(); }
}

/**
 * Data channels between peers: ordered per pair (like a reliable SCTP channel),
 * a latency per message, and links that can be cut and restored.
 */
export class Mesh {
  constructor(sim, { latency = [10, 60] } = {}) {
    this.sim = sim;
    this.latency = latency;
    this.links = new Map(); // "a|b" -> { up, lastAt }
    this.peers = new Map();
    this.messages = 0;
    this.bytes = 0;
  }
  key(a, b) { return a < b ? `${a}|${b}` : `${b}|${a}`; }
  add(peer) { this.peers.set(peer.id, peer); }
  remove(id) {
    this.peers.delete(id);
    for (const k of [...this.links.keys()]) {
      if (k.split("|").includes(id)) this.cut(...k.split("|"));
    }
  }
  connect(a, b) {
    const k = this.key(a, b);
    if (this.links.get(k)?.up) return;
    this.links.set(k, { up: true, lastAt: 0 });
    this.peers.get(a)?.onLinkUp(b);
    this.peers.get(b)?.onLinkUp(a);
  }
  cut(a, b) {
    const link = this.links.get(this.key(a, b));
    if (!link?.up) return;
    link.up = false;
    this.peers.get(a)?.onLinkDown(b);
    this.peers.get(b)?.onLinkDown(a);
  }
  isUp(a, b) { return this.links.get(this.key(a, b))?.up === true; }
  neighbours(id) {
    const out = [];
    for (const [k, l] of this.links) if (l.up && k.split("|").includes(id)) out.push(k.split("|").find((x) => x !== id));
    return out;
  }
  send(from, to, msg, size = 64) {
    const link = this.links.get(this.key(from, to));
    if (!link?.up) return false;
    this.messages++;
    this.bytes += size;
    // In order per pair: never deliver before the previous message on this link.
    const at = Math.max(this.sim.now + this.sim.uniform(...this.latency), link.lastAt + 0.01);
    link.lastAt = at;
    this.sim.after(at - this.sim.now, () => {
      if (link.up) this.peers.get(to)?.onMessage(from, msg);
    });
    return true;
  }
}
