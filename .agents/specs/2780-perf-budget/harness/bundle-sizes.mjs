#!/usr/bin/env node
// Bundle size per entry and route chunk from a Vite `dist/`, raw / gzip / brotli.
// Route cost = the static import closure of the route chunk minus what the entry already loads.
// Usage: node bundle-sizes.mjs <dist> [--json]
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";

const dist = path.resolve(process.argv[2] ?? "dist");
const assets = path.join(dist, "assets");
const files = readdirSync(assets).filter((f) => f.endsWith(".js"));
const size = new Map();
const imports = new Map();
const dyn = new Map();
for (const f of files) {
  const buf = readFileSync(path.join(assets, f));
  const src = buf.toString("utf8");
  size.set(f, {
    raw: buf.length,
    gz: gzipSync(buf, { level: 9 }).length,
    br: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  });
  const st = new Set();
  for (const m of src.matchAll(/(?:^|[;\s}])import\s*(?:[^"'()]*?from\s*)?["']\.\/([^"']+\.js)["']/g)) st.add(m[1]);
  // Vite's preload helper lists deps as "assets/x.js" strings inside __vite__mapDeps
  const dd = new Set();
  for (const m of src.matchAll(/import\(\s*["']\.\/([^"']+\.js)["']\s*\)/g)) dd.add(m[1]);
  imports.set(f, st);
  dyn.set(f, dd);
}

function closure(start) {
  const seen = new Set();
  const stack = [start];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f) || !size.has(f)) continue;
    seen.add(f);
    for (const d of imports.get(f) ?? []) stack.push(d);
  }
  return seen;
}
const sum = (set) =>
  [...set].reduce((a, f) => ({ raw: a.raw + size.get(f).raw, gz: a.gz + size.get(f).gz, br: a.br + size.get(f).br }), {
    raw: 0,
    gz: 0,
    br: 0,
  });

const html = readFileSync(path.join(dist, "index.html"), "utf8");
const entry = html.match(/type="module"[^>]*src="\/assets\/([^"]+\.js)"/)[1];
const entrySet = closure(entry);
const routes = {
  calendar: /^calendar-app-/,
  contacts: /^contacts-app-/,
  docs: /^docs-app-/,
  sheets: /^sheets-app-/,
  drive: /^drive-app-with-docs-/,
  notes: /^notes-app-/,
  tasks: /^tasks-app-/,
  meet: /^wegotworkspace-meet-live-route-/,
  settings: /^settings-app-/,
  admin: /^admin-app-/,
};
const out = { entry: { file: entry, chunks: entrySet.size, ...sum(entrySet) }, routes: {}, chunks: {} };
for (const [name, re] of Object.entries(routes)) {
  const f = files.find((x) => re.test(x));
  if (!f) continue;
  const c = closure(f);
  const extra = new Set([...c].filter((x) => !entrySet.has(x)));
  out.routes[name] = { file: f, chunks: extra.size, ...sum(extra) };
}
const all = new Set(files);
out.total = { chunks: all.size, ...sum(all) };
for (const f of [...files].sort((a, b) => size.get(b).raw - size.get(a).raw)) out.chunks[f] = size.get(f);

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const k = (n) => (n / 1024).toFixed(0).padStart(6);
  console.log("name        chunks  raw KiB  gz KiB  br KiB");
  const row = (n, v) => console.log(`${n.padEnd(12)}${String(v.chunks).padStart(6)} ${k(v.raw)}   ${k(v.gz)}  ${k(v.br)}`);
  row("entry", out.entry);
  for (const [n, v] of Object.entries(out.routes)) row(`+${n}`, v);
  row("all js", out.total);
  console.log("\nlargest chunks (raw / gz / br KiB):");
  for (const [f, v] of Object.entries(out.chunks).slice(0, 25)) console.log(`${k(v.raw)} ${k(v.gz)} ${k(v.br)}  ${f}`);
}
