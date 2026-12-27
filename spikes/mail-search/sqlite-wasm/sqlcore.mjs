// SQLite WASM + FTS5 mail index bench core. Used by sqlworker.mjs (OPFS sahpool) and by the
// throttled main-thread page (":memory:", CPU-cost estimate for a 4x phone).
import sqlite3InitModule from "/node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs";

let sqlite3, pool, db, gen;
export const state = {};

// ---- seeded generator, same distribution as server/gen.php (Zipf s=1.05 over 60k words) ----
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
async function makeGen(seed) {
  const words = (await (await fetch("/vocab.txt")).text()).split("\n");
  const V = words.length; const SL = 2_000_000; const table = new Int32Array(SL);
  let H = 0; for (let r = 1; r <= V; r++) H += 1 / r ** 1.05;
  let acc = 0, k = 0;
  for (let r = 1; r <= V; r++) { acc += 1 / r ** 1.05 / H; const end = Math.min(SL, Math.round(acc * SL)); for (; k < end; k++) table[k] = r - 1; }
  for (; k < SL; k++) table[k] = V - 1;
  const rnd = mulberry32(seed);
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const w = () => words[table[Math.floor(rnd() * SL)]];
  const sentence = (len) => { const s = []; for (let i = 0; i < len; i++) s.push(w()); const t = s.join(" "); return t[0].toUpperCase() + t.slice(1) + "."; };
  const text = (bytes) => { let out = "", p = ""; while (out.length < bytes) { p += sentence(int(6, 18)) + " "; if (int(0, 4) === 0) { out += p.trim() + "\n\n"; p = ""; } } return (out + p).slice(0, bytes); };
  const bodySize = () => { const z = Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd()); return Math.max(80, Math.min(65536, Math.floor(2048 * Math.exp(1.1 * z)))); };
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const domains = Array.from({ length: 300 }, () => words[int(0, 20000)] + "." + ["com", "nl", "org", "io", "de"][int(0, 4)]);
  const contacts = Array.from({ length: 3000 }, () => { const f = cap(words[int(0, 30000)]), l = cap(words[int(0, 30000)]); return `${f} ${l} ${f.toLowerCase()}.${l.toLowerCase()}@${domains[int(0, 299)]}`; });
  const me = "Sam Example sam@example.org";
  let thread = 0, left = 0, subject = "", i = 0;
  return {
    next() {
      i++;
      if (left === 0) { thread++; left = Math.min(12, 1 + Math.floor(-Math.log(int(1, 1000) / 1000) * 1.5)); subject = sentence(int(3, 8)).slice(0, -1); }
      const first = left; left--;
      const from = int(0, 3) === 0 ? me : contacts[int(0, 2999)];
      const to = int(0, 3) === 0 ? contacts[int(0, 2999)] : me;
      const cc = []; for (let c = int(0, 6) > 4 ? int(1, 4) : 0; c > 0; c--) cc.push(contacts[int(0, 2999)]);
      const body = text(bodySize()).toLowerCase();
      return { id: i, thread, received: 1_700_000_000 + i * 300, subject: (first ? "" : "Re: ") + subject, people: [from, to, ...cc].join(" "), preview: body.replace(/\s+/g, " ").slice(0, 256), body };
    },
  };
}

// ---- DB ----
export async function init({ vfs, file }) {
  const t0 = performance.now();
  sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
  const wasmMs = performance.now() - t0;
  let t1 = performance.now();
  const opfsVfsPresent = !!sqlite3.capi.sqlite3_vfs_find("opfs");
  if (vfs === "sahpool") {
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: "bench-pool", initialCapacity: 6, clearOnInit: false });
    const vfsMs = performance.now() - t1; t1 = performance.now();
    db = new pool.OpfsSAHPoolDb(file);
    return { wasmMs, vfsMs, openMs: performance.now() - t1, opfsVfsPresent, crossOriginIsolated: globalThis.crossOriginIsolated, version: sqlite3.version.libVersion };
  }
  db = new sqlite3.oo1.DB(":memory:");
  return { wasmMs, openMs: performance.now() - t1, opfsVfsPresent, version: sqlite3.version.libVersion };
}

const SCHEMA = `
PRAGMA page_size=4096; PRAGMA cache_size=-8000;
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL, received_at INTEGER NOT NULL, subject TEXT, people TEXT, preview TEXT);
CREATE INDEX IF NOT EXISTS messages_received ON messages(received_at);
CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts USING fts5(subject, people, preview, body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2');`;

export async function build({ n, batch = 1000 }) {
  db.exec(SCHEMA);
  gen = await makeGen(4012026);
  const insM = db.prepare("INSERT INTO messages (id, thread_id, received_at, subject, people, preview) VALUES (?,?,?,?,?,?)");
  const insF = db.prepare("INSERT INTO mail_fts (rowid, subject, people, preview, body) VALUES (?,?,?,?,?)");
  let genMs = 0, sqlMs = 0, textBytes = 0;
  state.samples = [];
  for (let done = 0; done < n; done += batch) {
    let t = performance.now();
    const rows = []; for (let j = 0; j < Math.min(batch, n - done); j++) rows.push(gen.next());
    genMs += performance.now() - t;
    for (const r of rows) { textBytes += r.body.length; if (Math.random() < 60 / n) state.samples.push(r.body); }
    t = performance.now();
    db.exec("BEGIN");
    for (const r of rows) {
      insM.bind([r.id, r.thread, r.received, r.subject, r.people, r.preview]).stepReset();
      insF.bind([r.id, r.subject, r.people, r.preview, r.body]).stepReset();
    }
    db.exec("COMMIT");
    sqlMs += performance.now() - t;
  }
  insM.finalize(); insF.finalize();
  let t = performance.now();
  db.exec("INSERT INTO mail_fts(mail_fts) VALUES('optimize')");
  const optimizeMs = performance.now() - t;
  return { genMs, insertMs: sqlMs, optimizeMs, textMB: textBytes / 1048576 };
}

export function insert100() {
  const insM = db.prepare("INSERT INTO messages (id, thread_id, received_at, subject, people, preview) VALUES (?,?,?,?,?,?)");
  const insF = db.prepare("INSERT INTO mail_fts (rowid, subject, people, preview, body) VALUES (?,?,?,?,?)");
  const rows = []; for (let j = 0; j < 100; j++) rows.push(gen.next());
  const t = performance.now();
  db.exec("BEGIN");
  for (const r of rows) { insM.bind([r.id, r.thread, r.received, r.subject, r.people, r.preview]).stepReset(); insF.bind([r.id, r.subject, r.people, r.preview, r.body]).stepReset(); }
  db.exec("COMMIT");
  insM.finalize(); insF.finalize();
  return { insert100Ms: performance.now() - t };
}

export function pickTerms(n) {
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.v USING fts5vocab('main', 'mail_fts', 'row')");
  const df = new Map();
  db.exec({ sql: "SELECT term, doc FROM temp.v WHERE length(term) >= 4", callback: (r) => df.set(r[0], r[1]) });
  const rare = (t) => (df.get(t) ?? 0) >= Math.max(3, n * 0.0005) && df.get(t) <= n * 0.002;
  const common = (t) => (df.get(t) ?? 0) >= n * 0.08 && df.get(t) <= n * 0.35;
  const sets = {};
  let s = 0;
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) % 2 ** 31; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  for (const k of [1, 2, 3]) for (const kind of ["rare", "common"]) {
    const got = [];
    for (let i = 0; got.length < 6 && i < 1000; i++) {
      const toks = [...new Set(state.samples[i % state.samples.length].split(/[^a-z]+/).filter(Boolean))];
      const r = shuffle(toks.filter(rare)), c = shuffle(toks.filter(common));
      if (kind === "rare" && r.length >= 1 && c.length >= k - 1) got.push([r[0], ...c.slice(0, k - 1)]);
      if (kind === "common" && c.length >= k) got.push(c.slice(0, k));
    }
    sets[`${k}-${kind}`] = got;
  }
  sets["1-everymail"] = [["polyergic"]];
  sets["1-prefix3"] = [["ade"], ["con"], ["ste"], ["pro"], ["int"], ["tra"]];
  state.sets = sets;
  return sets;
}

const QUERY = "SELECT m.id, m.thread_id FROM mail_fts f JOIN messages m ON m.id = f.rowid WHERE mail_fts MATCH ? ORDER BY m.received_at DESC, m.id DESC";
export function query(terms, limit) {
  const st = db.prepare(QUERY + (limit ? ` LIMIT ${limit}` : ""));
  st.bind([terms.map((t) => `"${t}"*`).join(" ")]);
  let hits = 0; while (st.step()) hits++;
  st.finalize();
  return hits;
}
export function runQueries(sets, runs = 5) {
  const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.round(p * (s.length - 1)))].toFixed(2); };
  const out = {};
  for (const [cell, list] of Object.entries(sets)) {
    const times = [], hits = [];
    for (const terms of list) {
      query(terms);
      for (let r = 0; r < runs; r++) { const t = performance.now(); const h = query(terms); times.push(performance.now() - t); if (r === 0) hits.push(h); }
    }
    out[cell] = { median: pct(times, 0.5), p95: pct(times, 0.95), avgHits: Math.round(hits.reduce((a, b) => a + b, 0) / hits.length) };
  }
  return out;
}
export function firstQuery(terms, limit) { const t = performance.now(); const hits = query(terms, limit); return { firstQueryMs: performance.now() - t, hits }; }

export function memory() {
  return { wasmHeapMB: sqlite3.wasm.heap8().byteLength / 1048576, pageCacheMB: db ? (db.selectValue("PRAGMA cache_size") < 0 ? -db.selectValue("PRAGMA cache_size") / 1024 : 0) : 0 };
}
export async function disk() {
  const est = await navigator.storage.estimate();
  let bytes = 0; const files = [];
  async function walk(dir, p) { for await (const [name, h] of dir.entries()) { if (h.kind === "file") { const f = await h.getFile(); bytes += f.size; files.push([p + name, f.size]); } else await walk(h, p + name + "/"); } }
  await walk(await navigator.storage.getDirectory(), "/");
  const dbBytes = db.selectValue("PRAGMA page_count") * db.selectValue("PRAGMA page_size");
  return { opfsBytes: bytes, dbBytes, usage: est.usage, quota: est.quota, persisted: await navigator.storage.persisted?.(), files: files.length };
}
export function close() { db?.close(); pool?.pauseVfs?.(); }
