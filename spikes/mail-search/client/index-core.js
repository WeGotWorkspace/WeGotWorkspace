const label = (a) => a.name?.trim() || a.email;
function doc(t) {
  const people = t.messages.flatMap((m) => [m.from, ...m.to, ...m.cc]).map((a) => `${label(a)} ${a.email}`).join(" ");
  const text = [...t.messages.flatMap((m) => m.body), ...t.messages.flatMap((m) => m.attachments.map((f) => f.name))].join(" ");
  return { id: t.id, subject: t.subject, people, text };
}
const MS_OPTS = { fields: ["subject", "people", "text"], searchOptions: { prefix: true, combineWith: "AND" } };

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("mailbench", 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

let tuned = false; let ms = null; let fx = null; let ids = null;


async function initIndex(kind, n) {
  tuned = kind === "minisearch-tuned"; if (tuned) kind = "minisearch";
  let t0 = performance.now();
  const db = await openDb();
  if (kind === "minisearch-json") {
    const json = await reqP(db.transaction("index").objectStore("index").get(`ms-${n}`));
    const readMs = performance.now() - t0; t0 = performance.now();
    ms = MiniSearch.loadJSON(json, MS_OPTS); fx = null;
    db.close();
    return { readMs, buildMs: performance.now() - t0, bytes: json.length };
  }
  let rows = await reqP(db.transaction(`threads-${n}`).objectStore(`threads-${n}`).getAll());
  db.close();
  const readMs = performance.now() - t0; t0 = performance.now();
  if (kind === "minisearch") {
    ms = new MiniSearch(MS_OPTS); fx = null;
    ms.addAll(rows.map(doc));
  } else {
    ms = null;
    fx = new FlexSearch.Index({ tokenize: "forward", cache: false });
    ids = new Array(rows.length);
    rows.forEach((t, i) => { const d = doc(t); ids[i] = d.id; fx.add(i, `${d.subject} ${d.people} ${d.text}`); });
  }
  rows = null;
  return { readMs, buildMs: performance.now() - t0 };
}
async function persistIndex(n) {
  const t0 = performance.now();
  const json = JSON.stringify(ms);
  const db = await openDb();
  const tx = db.transaction("index", "readwrite");
  tx.objectStore("index").put(json, `ms-${n}`);
  await new Promise((r) => { tx.oncomplete = r; });
  db.close();
  return { persistMs: performance.now() - t0, bytes: json.length };
}
function searchIndex(q) {
  q = q.trim().toLowerCase();
  if (!q) return { hits: 0, ids: [] };
  const found = ms ? ms.search(q, tuned ? { prefix: (term, i, terms) => i === terms.length - 1 && term.length >= 2 } : undefined).map((r) => r.id) : fx.search(q, { limit: 1e7 }).map((i) => ids[i]);
  return { hits: found.length, ids: found.slice(0, 200) };
}
function spinIndex() { const t0 = performance.now(); let x = 0; for (let i = 0; i < 3e7; i++) x += i % 7; return { ms: performance.now() - t0, x }; }
