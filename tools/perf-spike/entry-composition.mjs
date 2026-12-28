#!/usr/bin/env node
// Perf spike: what is in the entry closure and in each route chunk, by source module.
// Needs a build with sourcemaps:  (cd packages/apps && npx vite build --sourcemap --outDir <dir>)
// Usage: node tools/perf-spike/entry-composition.mjs <distDir> [route-prefix ...]
// Attribution: each chunk's minified bytes are split over its sources in proportion to the
// mapped generated characters (approximate, like source-map-explorer).
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const dist = process.argv[2];
const assets = path.join(dist, "assets");
const files = readdirSync(assets);
const staticImport = /(?:^|[;\s}])import\s*(?:[^"'()]*?from\s*)?["']\.\/([^"']+\.js)["']/g;
const imports = (f) => [...readFileSync(path.join(assets, f), "utf8").matchAll(staticImport)].map((m) => m[1]);
function closure(start) {
  const seen = new Set();
  const stack = [start];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const i of imports(f)) stack.push(i);
  }
  return seen;
}

// VLQ decode of mappings -> count generated chars per source.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function perSource(file) {
  let map;
  try {
    map = JSON.parse(readFileSync(path.join(assets, file + ".map"), "utf8"));
  } catch {
    return { "(no map)": readFileSync(path.join(assets, file)).length };
  }
  const code = readFileSync(path.join(assets, file), "utf8").split("\n");
  const out = {};
  let src = 0;
  map.mappings.split(";").forEach((line, li) => {
    let col = 0;
    const segs = [];
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const vals = [];
      let v = 0, shift = 0;
      for (const ch of seg) {
        const d = B64.indexOf(ch);
        v += (d & 31) << shift;
        if (d & 32) shift += 5;
        else { vals.push(v & 1 ? -(v >>> 1) : v >>> 1); v = 0; shift = 0; }
      }
      col += vals[0];
      if (vals.length > 1) src += vals[1];
      segs.push([col, vals.length > 1 ? src : -1]);
    }
    const len = (code[li] ?? "").length;
    segs.forEach(([c, s], i) => {
      const end = i + 1 < segs.length ? segs[i + 1][0] : len;
      if (s < 0) return;
      const name = map.sources[s];
      out[name] = (out[name] ?? 0) + Math.max(0, end - c);
    });
  });
  return out;
}

function bucket(source) {
  const s = source.replace(/^(\.\.\/)+/, "");
  const nm = s.lastIndexOf("node_modules/");
  if (nm >= 0) {
    const rest = s.slice(nm + 13).split("/");
    return "npm:" + (rest[0].startsWith("@") ? rest[0] + "/" + rest[1] : rest[0]);
  }
  const m = /src\/(lib\/[^/]+|[^/]+)/.exec(s);
  return m ? m[1] : s;
}

function report(label, chunkFiles) {
  const totals = {};
  let raw = 0, gz = 0;
  for (const f of chunkFiles) {
    const buf = readFileSync(path.join(assets, f));
    raw += buf.length;
    gz += gzipSync(buf, { level: 9 }).length;
    const per = perSource(f);
    const sum = Object.values(per).reduce((a, b) => a + b, 0) || 1;
    for (const [k, v] of Object.entries(per)) {
      const b = bucket(k);
      totals[b] = (totals[b] ?? 0) + (v / sum) * buf.length;
    }
  }
  console.log(`\n## ${label}: ${chunkFiles.size ?? chunkFiles.length} chunks, ${(raw / 1024).toFixed(0)} KiB min, ${(gz / 1024).toFixed(0)} KiB gzip`);
  console.log("| module group | KiB (min, approx) | share |\n|---|---:|---:|");
  for (const [k, v] of Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 25)) {
    console.log(`| ${k} | ${(v / 1024).toFixed(0)} | ${((v / raw) * 100).toFixed(1)}% |`);
  }
}

const html = readFileSync(path.join(dist, "index.html"), "utf8");
const entry = /src="\/assets\/(index-[^"]+\.js)"/.exec(html)[1];
const entryClosure = closure(entry);
report(`entry (${entry})`, entryClosure);
for (const prefix of process.argv.slice(3)) {
  const f = files.find((x) => x.startsWith(prefix + "-") && x.endsWith(".js"));
  if (!f) { console.log(`\n(no chunk for ${prefix})`); continue; }
  const route = new Set([...closure(f)].filter((x) => !entryClosure.has(x)));
  report(`route ${prefix}`, route);
}
