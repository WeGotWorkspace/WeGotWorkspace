// Inclusive time per "owner": each sample goes to the nearest ancestor frame whose source
// matches an owner pattern (the pagination code first), else to "other <top source>".
//   node incl.mjs <dist> <file.cpuprofile> [keys]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { SourceMapConsumer } = require("/Users/woutervroege/Sites/sabre-installer/.claude/worktrees/awesome-sinoussi-a414cc/node_modules/.pnpm/source-map@0.6.1/node_modules/source-map");
const [dist, file, keysArg] = process.argv.slice(2);
const keys = Number(keysArg ?? 20);
const consumers = new Map();
function src(f) {
  const file = f.url.split("/assets/")[1];
  if (!file) return f.url ? "(other)" : "(native)";
  let c = consumers.get(file);
  if (c === undefined) { try { c = new SourceMapConsumer(JSON.parse(fs.readFileSync(path.join(dist, "assets", file + ".map"), "utf8"))); } catch { c = null; } consumers.set(file, c); }
  if (!c) return file;
  const pos = c.originalPositionFor({ line: f.lineNumber + 1, column: f.columnNumber });
  const s = (pos.source ?? file).replace(/^(\.\.\/)+/, "");
  const nm = s.lastIndexOf("node_modules/");
  if (nm >= 0) { const rest = s.slice(nm + 13); return "npm:" + rest.split("/").slice(0, rest.startsWith("@") ? 2 : 1).join("/"); }
  return s.replace(/^.*?src\//, "");
}
const OWNERS = [
  ["pagination-plus (library)", /tiptap-pagination-plus/],
  ["page-break-fill", /text-editor-page-break-fill/],
  ["page-columns", /text-editor-page-columns/],
  ["page-rows", /text-editor-page-rows/],
  ["pagination (ours)", /text-editor-pagination|page-flow|text-editor-pages/],
];
const p = JSON.parse(fs.readFileSync(file, "utf8"));
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const srcCache = new Map();
const srcOf = (n) => { if (!srcCache.has(n.id)) srcCache.set(n.id, n.callFrame.url ? src(n.callFrame) : n.callFrame.functionName); return srcCache.get(n.id); };
const out = new Map();
let busy = 0;
p.samples.forEach((id, i) => {
  const dt = (p.timeDeltas[i + 1] ?? 0) / 1000;
  const leaf = byId.get(id);
  if (leaf.callFrame.functionName === "(idle)") return;
  busy += dt;
  let owner = null, top = null;
  for (let n = leaf; n; n = byId.get(parent.get(n.id))) {
    const s = srcOf(n);
    const hit = OWNERS.find(([, re]) => re.test(s));
    if (hit) { owner = hit[0]; break; }
    if (n.callFrame.url && !top) top = s;
  }
  const k = owner ?? `other: ${["(program)", "(garbage collector)"].includes(leaf.callFrame.functionName) ? leaf.callFrame.functionName : top ?? "(native)"}`;
  out.set(k, (out.get(k) ?? 0) + dt);
});
console.log(`busy ${Math.round(busy)} ms = ${Math.round(busy / keys)} ms/key`);
for (const [k, v] of [...out].sort((a, b) => b[1] - a[1]).slice(0, 22)) console.log(`${Math.round(v / keys).toString().padStart(5)} ms/key  ${k}`);
