#!/usr/bin/env node
/**
 * Data-worker spike (#2780), follow-up: what inside React makes the long tasks?
 * Reads a trace from trace-breakdown.mjs. For every JS sample in a main-thread task >= 50 ms
 * whose stack has a React frame (react-dom / scheduler):
 *   phase    - render (beginWork/completeWork, sync or concurrent work loop), commit-mutation
 *              (DOM writes), commit-layout (useLayoutEffect, refs), passive (useEffect), other
 *   loop     - workLoopSync vs workLoopConcurrent (does React yield?)
 *   where    - the nearest app or library frame from the leaf (whose code runs), else
 *              "react internals" or the native DOM call
 * Usage: node react-zoom.mjs <trace.json> [dist]
 */
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const { SourceMapConsumer } = createRequire(path.join(repo, "node_modules/.pnpm/source-map-js@1.2.2/node_modules/source-map-js/package.json"))("source-map-js");
const [tracePath, dist = path.join(repo, "packages/apps/dist")] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(tracePath, "utf8"));
const events = raw.traceEvents ?? raw;

const tn = new Map();
for (const e of events) if (e.ph === "M" && e.name === "thread_name") tn.set(`${e.pid}:${e.tid}`, e.args.name);
const run = new Map();
for (const e of events) if (e.ph === "X" && e.name === "RunTask" && tn.get(`${e.pid}:${e.tid}`) === "CrRendererMain") run.set(`${e.pid}:${e.tid}`, (run.get(`${e.pid}:${e.tid}`) ?? 0) + e.dur);
const [mainPid, mainTid] = [...run.entries()].sort((a, b) => b[1] - a[1])[0][0].split(":").map(Number);
const onMain = (e) => e.pid === mainPid && e.tid === mainTid;
const navStart = events.filter((e) => onMain(e) && e.name === "navigationStart" && /\/\/[^/]+\/(?!favicon)/.test(e.args?.data?.documentLoaderURL ?? "")).map((e) => e.ts).sort((a, b) => a - b)[0];
const longTasks = events.filter((e) => onMain(e) && e.ph === "X" && e.name === "RunTask" && e.ts >= navStart && e.dur >= 50_000).sort((a, b) => a.ts - b.ts);
const LAYOUT = new Set(["UpdateLayoutTree", "Layout", "RecalculateStyles", "PrePaint", "Paint", "Layerize", "UpdateLayer", "UpdateLayerTree", "HitTest", "IntersectionObserverController::computeIntersections", "PaintImage", "Commit", "ScrollLayer", "Decode Image"]);
const layoutIv = [];
for (const e of events.filter((x) => onMain(x) && x.ph === "X" && LAYOUT.has(x.name) && x.ts >= navStart).sort((a, b) => a.ts - b.ts)) {
  const last = layoutIv[layoutIv.length - 1];
  if (last && e.ts <= last[1]) last[1] = Math.max(last[1], e.ts + e.dur);
  else layoutIv.push([e.ts, e.ts + e.dur]);
}
const inLayout = (ts) => { let lo = 0, hi = layoutIv.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (ts < layoutIv[m][0]) hi = m - 1; else if (ts >= layoutIv[m][1]) lo = m + 1; else return true; } return false; };

const nodes = new Map();
const samples = [];
const profIds = new Set(events.filter((e) => e.name === "Profile" && onMain(e)).map((e) => e.id));
const start = new Map(events.filter((e) => e.name === "Profile" && profIds.has(e.id)).map((e) => [e.id, e.args.data.startTime]));
const last = new Map();
for (const e of events) {
  if (e.name !== "ProfileChunk" || !profIds.has(e.id) || e.pid !== mainPid) continue;
  const cp = e.args.data.cpuProfile ?? {};
  for (const n of cp.nodes ?? []) nodes.set(n.id, n);
  let ts = last.get(e.id) ?? start.get(e.id);
  const d = e.args.data.timeDeltas ?? [];
  (cp.samples ?? []).forEach((id, i) => { ts += d[i] ?? 0; samples.push([ts, id]); });
  last.set(e.id, ts);
}
samples.sort((a, b) => a[0] - b[0]);
for (const n of nodes.values()) for (const c of n.children ?? []) if (nodes.get(c)) nodes.get(c).parent = n.id;

const consumers = new Map();
const consumer = (url) => {
  if (consumers.has(url)) return consumers.get(url);
  const m = url.match(/\/assets\/([^/?#]+\.js)/);
  const f = m && path.join(dist, "assets", `${m[1]}.map`);
  const c = f && existsSync(f) ? new SourceMapConsumer(JSON.parse(readFileSync(f, "utf8"))) : null;
  consumers.set(url, c);
  return c;
};
const frameCache = new Map();
/** { src, fn } for a node, source-mapped; fn from the map's name or the original line. */
function frame(n) {
  if (frameCache.has(n.id)) return frameCache.get(n.id);
  const cf = n.callFrame;
  let src = cf.url ? cf.url.replace(/^https?:\/\/[^/]+/, "") : `(${cf.functionName || "native"})`;
  let fn = cf.functionName || "";
  if (cf.url?.includes("/assets/")) {
    const c = consumer(cf.url);
    if (c && cf.lineNumber >= 0) {
      const o = c.originalPositionFor({ line: cf.lineNumber + 1, column: cf.columnNumber });
      if (o.source) {
        src = o.source.replace(/^(\.\.\/)+/, "").replace(/.*node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?/, "npm:");
        let name = o.name;
        if (!name) {
          const text = c.sourceContentFor(o.source, true);
          const line = text?.split("\n")[o.line - 1] ?? "";
          name = line.match(/function\s+([\w$]+)/)?.[1] ?? line.match(/(?:const|let|var)\s+([\w$]+)\s*=/)?.[1] ?? line.match(/([\w$]+)\s*\(/)?.[1];
        }
        fn = name ?? fn;
      }
    }
  }
  const r = { src, fn };
  frameCache.set(n.id, r);
  return r;
}
const isReact = (s) => /^npm:(react-dom|scheduler|react)\//.test(s);
const RENDER = /^(performUnitOfWork|beginWork|completeWork|workLoopSync|workLoopConcurrent\w*|renderRootSync|renderRootConcurrent|renderWithHooks|updateFunctionComponent|mountIndeterminateComponent|reconcileChildren\w*|completeUnitOfWork|updateMemoComponent|updateSimpleMemoComponent|mountLazyComponent|updateForwardRef)$/;
const COMMIT_MUT = /^(commitMutationEffects\w*|commitReconciliationEffects|commitPlacement|insertOrAppendPlacementNode\w*|commitDeletionEffects\w*|commitUpdate|commitTextUpdate|recursivelyTraverseMutationEffects)$/;
const COMMIT_LAYOUT = /^(commitLayoutEffects\w*|commitHookLayoutEffects|commitHookEffectListMount|commitAttachRef|recursivelyTraverseLayoutEffects|commitLayoutEffectOnFiber)$/;
const PASSIVE = /^(flushPassiveEffects\w*|commitPassiveMountEffects\w*|commitPassiveUnmountEffects\w*|commitPassiveMountOnFiber|recursivelyTraversePassiveMountEffects)$/;
const COMMIT = /^(commitRoot\w*|commitRootImpl|flushLayoutEffects|flushMutationEffects)$/;

const agg = { total: 0, phase: new Map(), loop: new Map(), where: new Map(), wherePhase: new Map() };
const add = (m, k, w) => m.set(k, (m.get(k) ?? 0) + w);
let si = 0;
for (const t of longTasks) {
  const end = t.ts + t.dur;
  while (si < samples.length && samples[si][0] < t.ts) si++;
  for (let j = si; j < samples.length && samples[j][0] < end; j++) {
    const [ts, id] = samples[j];
    const w = Math.min((j + 1 < samples.length ? Math.min(samples[j + 1][0], end) : end) - ts, 2000);
    if (inLayout(ts)) continue;
    const chain = [];
    for (let n = nodes.get(id); n; n = n.parent != null ? nodes.get(n.parent) : undefined) chain.push(frame(n));
    if (!chain.some((f) => isReact(f.src))) continue;
    if (chain[0]?.fn === "(garbage collector)") continue;
    agg.total += w;
    // Phase: the outermost-meaningful React phase frame, scanning from the leaf (innermost wins
    // between passive/layout/mutation, which never nest; render never nests in commit).
    let phase = "other react";
    for (const f of chain) {
      if (!isReact(f.src)) continue;
      if (PASSIVE.test(f.fn)) { phase = "passive effects (useEffect)"; break; }
      if (COMMIT_LAYOUT.test(f.fn)) { phase = "commit: layout effects / refs"; break; }
      if (COMMIT_MUT.test(f.fn)) { phase = "commit: DOM mutation"; break; }
      if (COMMIT.test(f.fn)) { phase = "commit: other"; break; }
      if (RENDER.test(f.fn)) { phase = "render"; break; }
    }
    add(agg.phase, phase, w);
    const loop = chain.find((f) => isReact(f.src) && /^(workLoopSync|workLoopConcurrent\w*|performSyncWorkOnRoot|flushSyncWorkAcrossRoots\w*|flushSync\w*)$/.test(f.fn));
    add(agg.loop, loop ? loop.fn : "(no work loop on stack)", w);
    const leaf = chain.find((f) => !isReact(f.src) && !/^\((program|native|anon)\)$/.test(f.src));
    let where;
    if (!leaf || chain.indexOf(leaf) > chain.findIndex((f) => isReact(f.src))) {
      const first = chain[0];
      where = /^\(/.test(first.src) && first.fn ? `DOM/native: ${first.fn}` : "react internals";
      if (!/^\(/.test(first.src) && isReact(first.src)) where = "react internals";
    } else where = leaf.src.startsWith("src/") ? `${leaf.src}${leaf.fn ? ` ${leaf.fn}` : ""}` : leaf.src;
    add(agg.where, where, w);
    add(agg.wherePhase, `${phase} | ${where.startsWith("src/") ? where.split(" ")[0] : where}`, w);
  }
}
const ms = (v) => Math.round(v / 1000);
const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ ms: ms(v), what: k }));
console.log(JSON.stringify({ trace: path.basename(tracePath), reactMs: ms(agg.total), phase: top(agg.phase, 10), loop: top(agg.loop, 8), where: top(agg.where, 30), wherePhase: top(agg.wherePhase, 25) }));
