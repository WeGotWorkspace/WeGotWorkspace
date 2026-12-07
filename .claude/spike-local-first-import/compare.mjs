// usage: node compare.mjs a.ndjson b.ndjson [--max N] — field-level diff of two converter outputs.
import { readFileSync } from "node:fs";
const [a, b] = [process.argv[2], process.argv[3]].map((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)));
function flat(o, p = "", out = {}) {
  if (Array.isArray(o)) { if (o.length === 0) out[p] = "[]"; o.forEach((v, i) => flat(v, `${p}[${i}]`, out)); }
  else if (o && typeof o === "object") { const k = Object.keys(o); if (!k.length) out[p] = "{}"; for (const x of k) flat(o[x], p ? `${p}.${x}` : x, out); }
  else out[p] = JSON.stringify(o);
  return out;
}
// ids differ in value but not necessarily in structure: also compare modulo map keys
const norm = (p) => p.replace(/\.(p_[A-Za-z0-9_-]{24})(-\d+)?/g, ".<id>");
const stats = { cards: Math.max(a.length, b.length), identical: 0, identicalModuloIds: 0 };
const byField = new Map();
const examples = new Map();
for (let i = 0; i < stats.cards; i++) {
  const fa = flat(a[i] ?? {}), fb = flat(b[i] ?? {});
  const ka = new Set(Object.keys(fa)), kb = new Set(Object.keys(fb));
  let same = true;
  for (const k of new Set([...ka, ...kb])) if (fa[k] !== fb[k]) same = false;
  if (same) { stats.identical++; continue; }
  const na = {}, nb = {};
  for (const k of ka) na[norm(k)] = (na[norm(k)] ?? []).concat(fa[k]);
  for (const k of kb) nb[norm(k)] = (nb[norm(k)] ?? []).concat(fb[k]);
  let sameNorm = true;
  for (const k of new Set([...Object.keys(na), ...Object.keys(nb)])) {
    const x = JSON.stringify((na[k] ?? []).sort()), y = JSON.stringify((nb[k] ?? []).sort());
    if (x !== y) { sameNorm = false; const f = k.replace(/\[\d+\]/g, "[]"); byField.set(f, (byField.get(f) ?? 0) + 1); if (!examples.has(f)) examples.set(f, { card: i, uid: a[i]?.uid ?? a[i]?.__error, php: na[k]?.slice(0, 2), ts: nb[k]?.slice(0, 2) }); }
  }
  if (sameNorm) { stats.identicalModuloIds++; if ((stats.idOnly ??= []).length < 6) stats.idOnly.push(a[i]?.uid); stats.idOnlyCount = (stats.idOnlyCount ?? 0) + 1; }
}
console.log(JSON.stringify(stats));
for (const [f, n] of [...byField].sort((x, y) => y[1] - x[1])) console.log(String(n).padStart(6), f, JSON.stringify(examples.get(f)));
