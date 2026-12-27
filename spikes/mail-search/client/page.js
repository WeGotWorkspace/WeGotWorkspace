// Bare bench page: the current in-memory filter (verbatim from mail-core/src/mail-search.ts)
// against a worker-held local index. Driven over CDP by run.mjs.

// --- copied from mail-thread-utils.ts / mail-search.ts (integration/401-mail) ---
function threadUnread(thread) { return thread.messages.some((m) => m.unread); }
function threadHasAttachments(thread) { return thread.messages.some((m) => m.attachments.length > 0); }
function addressLabel(address) { return address.name?.trim() || address.email; }
function tokens(query) {
  return [...query.matchAll(/(?:[^\s"]+:)?"[^"]*"|\S+/g)].map((match) => match[0].replace(/"/g, ""));
}
function parseMailSearch(query) {
  const parsed = { terms: [], from: [], to: [], subject: [], tag: [], isUnread: false, isStarred: false, hasAttachment: false };
  for (const token of tokens(query.trim())) {
    const colon = token.indexOf(":");
    const key = colon > 0 ? token.slice(0, colon).toLowerCase() : "";
    const value = colon > 0 ? token.slice(colon + 1).toLowerCase() : token.toLowerCase();
    if (!value) continue;
    if (key === "from") parsed.from.push(value);
    else if (key === "to") parsed.to.push(value);
    else if (key === "subject") parsed.subject.push(value);
    else if (key === "tag") parsed.tag.push(value);
    else if (key === "is" && value === "unread") parsed.isUnread = true;
    else if (key === "is" && value === "starred") parsed.isStarred = true;
    else if (key === "has" && value === "attachment") parsed.hasAttachment = true;
    else parsed.terms.push(token.toLowerCase());
  }
  return parsed;
}
const includesAll = (haystack, needles) => needles.every((needle) => haystack.includes(needle));
function threadMatchesSearch(thread, query) {
  if (query.isUnread && !threadUnread(thread)) return false;
  if (query.isStarred && !thread.starred) return false;
  if (query.hasAttachment && !threadHasAttachments(thread)) return false;
  const people = (pick) =>
    thread.messages
      .flatMap((message) => (pick === "from" ? [message.from] : [...message.to, ...message.cc]))
      .map((address) => `${addressLabel(address)} ${address.email}`.toLowerCase())
      .join(" ");
  if (!includesAll(people("from"), query.from)) return false;
  if (!includesAll(people("to"), query.to)) return false;
  const subject = thread.subject.toLowerCase();
  if (!includesAll(subject, query.subject)) return false;
  if (!query.tag.every((wanted) => thread.tags.some((tag) => tag.includes(wanted)))) return false;
  if (query.terms.length === 0) return true;
  const text = [
    subject,
    people("from"),
    people("to"),
    ...thread.messages.flatMap((message) => message.body),
    ...thread.messages.flatMap((message) => message.attachments.map((file) => file.name)),
  ].join(" ").toLowerCase();
  return includesAll(text, query.terms);
}
// --- end copy ---

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("mailbench", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("threads-10000", { keyPath: "id" });
      req.result.createObjectStore("threads-100000", { keyPath: "id" });
      req.result.createObjectStore("index");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });

let worker = null;
let seq = 0;
const pending = new Map();
function call(msg) {
  return new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); worker.postMessage({ ...msg, id }); });
}

window.bench = {
  async seed(n) {
    const db = await openDb();
    const count = await reqP(db.transaction(`threads-${n}`).objectStore(`threads-${n}`).count());
    if (count >= n) { db.close(); return { seeded: false, count }; }
    const text = await (await fetch(`/client-threads-${n}.jsonl`)).text();
    const lines = text.split("\n").filter(Boolean);
    for (let i = 0; i < lines.length; i += 5000) {
      const tx = db.transaction(`threads-${n}`, "readwrite");
      const st = tx.objectStore(`threads-${n}`);
      for (const line of lines.slice(i, i + 5000)) st.put(JSON.parse(line));
      await done(tx);
    }
    db.close();
    return { seeded: true, count: lines.length };
  },
  async loadFilter(n) {
    const t0 = performance.now();
    const db = await openDb();
    window.threads = await reqP(db.transaction(`threads-${n}`).objectStore(`threads-${n}`).getAll());
    db.close();
    return { firstLoadMs: performance.now() - t0, rows: window.threads.length };
  },
  filterKeys(queries) {
    const out = [];
    for (const { k, q } of queries) {
      for (let i = 1; i <= q.length; i++) {
        const t0 = performance.now();
        const parsed = parseMailSearch(q.slice(0, i));
        const hits = window.threads.filter((t) => threadMatchesSearch(t, parsed)).length;
        out.push({ k, ms: performance.now() - t0, hits });
      }
    }
    return out;
  },
  async startWorker(kind, n) {
    const t0 = performance.now();
    worker = new Worker("/worker.js");
    worker.onmessage = (e) => { const r = pending.get(e.data.id); pending.delete(e.data.id); r(e.data); };
    const res = await call({ cmd: "init", kind, n });
    return { ...res, firstLoadMs: performance.now() - t0 };
  },
  persist(n) { return call({ cmd: "persist", n }); },
  spin() { return call({ cmd: "spin" }); },
  spinMain() { const t0 = performance.now(); let x = 0; for (let i = 0; i < 3e7; i++) x += i % 7; return { ms: performance.now() - t0, x }; },
  async inlineStart(kind, n) { const t0 = performance.now(); const r = await initIndex(kind, n); return { ...r, firstLoadMs: performance.now() - t0 }; },
  inlineKeys(queries) {
    const out = [];
    for (const { k, q } of queries) for (let i = 1; i <= q.length; i++) { const t0 = performance.now(); const r = searchIndex(q.slice(0, i)); out.push({ k, ms: performance.now() - t0, hits: r.hits }); }
    return out;
  },
  async echoRoundTrip() { const xs = []; for (let i = 0; i < 50; i++) { const t0 = performance.now(); await call({ cmd: "echo" }); xs.push(performance.now() - t0); } xs.sort((a, b) => a - b); return xs[25]; },
  async workerKeys(queries) {
    const out = [];
    for (const { k, q } of queries) {
      for (let i = 1; i <= q.length; i++) {
        const t0 = performance.now();
        const r = await call({ cmd: "search", q: q.slice(0, i) });
        out.push({ k, ms: performance.now() - t0, hits: r.hits });
      }
    }
    return out;
  },
};
