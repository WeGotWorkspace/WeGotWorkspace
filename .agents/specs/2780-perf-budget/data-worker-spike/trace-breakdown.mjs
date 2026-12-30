#!/usr/bin/env node
/**
 * Data-worker spike (#2780): where does main-thread long-task time go on a cold load?
 *
 * Per page: fresh context (no SW, no IndexedDB), token sign-in, CPU throttle Nx, Chrome trace
 * (timeline + sampled JS stacks) from navigation until ready + SETTLE. Every sample inside a
 * main-thread task >= 50 ms is put in one bucket:
 *   layout  - inside a style/layout/paint trace event (forced reflow included)
 *   data    - a JS stack whose nearest known frame is data code (Dexie, offline/, jmap-client,
 *             api/, sync, parsers, the JSON wrapper below)
 *   react   - nearest known frame is react-dom/scheduler, or component code under a React frame
 *   gc      - (garbage collector)
 *   other   - app code outside React (router, shell setup...), compile, (program), unsampled time
 * response.json() is wrapped (text() + JSON.parse in JS) so parsing shows in the samples; that
 * moves UTF-8 decoding into the sampled stack too, both are work a worker would take.
 *
 * Usage: node trace-breakdown.mjs <outDir> <page> <rate> [round]
 * Env: BASE (app origin), API, DIST (packages/apps/dist with .map files), SETTLE_MS (10000),
 *      SEED (seed.json path)
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const req = createRequire(path.join(repo, "packages/apps/package.json"));
const { chromium } = req("playwright");
const { SourceMapConsumer } = createRequire(path.join(repo, "node_modules/.pnpm/source-map-js@1.2.2/node_modules/source-map-js/package.json"))("source-map-js");

const [outDir, pageKey, rateArg = "4", round = "1"] = process.argv.slice(2);
const RATE = Number(rateArg);
const BASE = process.env.BASE ?? "http://127.0.0.1:4192";
const API = process.env.API ?? "http://127.0.0.1:9083";
const DIST = process.env.DIST ?? path.join(repo, "packages/apps/dist");
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 10_000);
const seed = JSON.parse(readFileSync(process.env.SEED ?? path.join(repo, "apps/wegotworkspace/wgw-content/perf-seed.json"), "utf8"));
const { PAGES } = await import(path.join(repo, "tools/perf/pages.mjs"));
const page = PAGES.find((p) => p.key === pageKey);
if (!page) throw new Error(`unknown page ${pageKey}`);
mkdirSync(outDir, { recursive: true });

const JSON_WRAP = `(() => {
  const orig = Response.prototype.json;
  window.__jsonStats = { n: 0, ms: 0, bytes: 0 };
  Response.prototype.json = async function __wgwSpikeJson() {
    const text = await this.text();
    const t0 = performance.now();
    const v = JSON.parse(text);
    const s = window.__jsonStats; s.n++; s.ms += performance.now() - t0; s.bytes += text.length;
    return v;
  };
})();`;

async function signIn() {
  const res = await fetch(`${API}/api/v1/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "storybook-dev" }),
  });
  if (!res.ok) throw new Error(`sign-in ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  return { token: (await res.json()).access_token, refresh: cookie?.split(";")[0].slice("wgw_refresh=".length) ?? null };
}

const browser = await chromium.launch({ channel: "chromium" });
const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1400, height: 900 } });
const { token, refresh } = await signIn();
if (refresh) await context.addCookies([{ name: "wgw_refresh", value: refresh, domain: new URL(BASE).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
await context.addInitScript((t) => {
  localStorage.setItem("wgw.api.access_token", t);
  localStorage.setItem("wgw.api.session_kind", "member");
}, token);
if (process.env.FLAG) await context.addInitScript((k) => localStorage.setItem(k, "1"), process.env.FLAG);
await context.addInitScript(JSON_WRAP);
const tab = await context.newPage();
await tab.goto("/favicon.ico").catch(() => undefined); // origin + init scripts, nothing of the app yet
const cdp = await context.newCDPSession(tab);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: RATE });
const categories = ["devtools.timeline", "disabled-by-default-devtools.timeline", "toplevel", "v8.execute", "disabled-by-default-v8.cpu_profiler", "blink.user_timing"].join(",");
await browser.startTracing(tab, { categories: categories.split(",") });
const t0 = Date.now();
await tab.goto(page.route(seed));
await tab.locator(page.ready).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 180_000 });
const readyMs = Date.now() - t0;
await tab.waitForTimeout(SETTLE_MS);
const power = (await import("node:child_process")).execSync("pmset -g batt").toString().includes("AC Power") ? "AC" : "battery";
const jsonStats = await tab.evaluate(() => window.__jsonStats);
const traceBuf = await browser.stopTracing();
await browser.close();
const tracePath = path.join(outDir, `${pageKey}-${RATE}x-r${round}.trace.json`);
writeFileSync(tracePath, traceBuf);

// ---------- analysis ----------
const events = JSON.parse(traceBuf.toString()).traceEvents ?? JSON.parse(traceBuf.toString());
const threadName = new Map();
for (const e of events) if (e.ph === "M" && e.name === "thread_name") threadName.set(`${e.pid}:${e.tid}`, e.args.name);
// The renderer main thread of our page: the CrRendererMain with the most RunTask time.
const runByThread = new Map();
for (const e of events) if (e.ph === "X" && e.name === "RunTask" && threadName.get(`${e.pid}:${e.tid}`) === "CrRendererMain") runByThread.set(`${e.pid}:${e.tid}`, (runByThread.get(`${e.pid}:${e.tid}`) ?? 0) + e.dur);
const mainKey = [...runByThread.entries()].sort((a, b) => b[1] - a[1])[0][0];
const [mainPid, mainTid] = mainKey.split(":").map(Number);
const onMain = (e) => e.pid === mainPid && e.tid === mainTid;
const navStart = events.filter((e) => onMain(e) && e.name === "navigationStart" && (e.args?.data?.documentLoaderURL ?? "").startsWith(BASE + "/") && !(e.args?.data?.documentLoaderURL ?? "").includes("favicon")).map((e) => e.ts).sort((a, b) => a - b)[0] ?? Math.min(...events.filter(onMain).filter((e) => e.ts).map((e) => e.ts));
const readyTs = navStart + readyMs * 1000;

const allTasks = events.filter((e) => onMain(e) && e.ph === "X" && e.name === "RunTask" && e.ts >= navStart).sort((a, b) => a.ts - b.ts);
const longTasks = allTasks.filter((e) => e.dur >= 50_000);
const LAYOUT = new Set(["UpdateLayoutTree", "Layout", "RecalculateStyles", "PrePaint", "Paint", "Layerize", "UpdateLayer", "UpdateLayerTree", "HitTest", "IntersectionObserverController::computeIntersections", "PaintImage", "Commit", "ScrollLayer", "Decode Image"]);
const layoutEv = events.filter((e) => onMain(e) && e.ph === "X" && LAYOUT.has(e.name) && e.ts >= navStart).sort((a, b) => a.ts - b.ts);
// Merge layout intervals (nested events) for point lookup.
const layoutIv = [];
for (const e of layoutEv) {
  const last = layoutIv[layoutIv.length - 1];
  if (last && e.ts <= last[1]) last[1] = Math.max(last[1], e.ts + e.dur);
  else layoutIv.push([e.ts, e.ts + e.dur]);
}
const inLayout = (ts) => {
  let lo = 0, hi = layoutIv.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (ts < layoutIv[m][0]) hi = m - 1;
    else if (ts >= layoutIv[m][1]) lo = m + 1;
    else return true;
  }
  return false;
};

// CPU profile chunks for the main thread.
const nodes = new Map();
const samples = []; // [ts, nodeId]
const profIds = new Set(events.filter((e) => e.name === "Profile" && e.pid === mainPid && e.tid === mainTid).map((e) => e.id));
const profStart = new Map(events.filter((e) => e.name === "Profile" && profIds.has(e.id)).map((e) => [e.id, e.args.data.startTime]));
const lastTs = new Map();
for (const e of events) {
  if (e.name !== "ProfileChunk" || !profIds.has(e.id) || e.pid !== mainPid) continue;
  const cp = e.args.data.cpuProfile ?? {};
  for (const n of cp.nodes ?? []) nodes.set(n.id, n);
  let ts = lastTs.get(e.id) ?? profStart.get(e.id);
  const deltas = e.args.data.timeDeltas ?? [];
  (cp.samples ?? []).forEach((id, i) => {
    ts += deltas[i] ?? 0;
    samples.push([ts, id]);
  });
  lastTs.set(e.id, ts);
}
samples.sort((a, b) => a[0] - b[0]);

// Source maps.
const consumers = new Map();
function consumer(url) {
  if (consumers.has(url)) return consumers.get(url);
  let c = null;
  const m = url.match(/\/assets\/([^/?#]+\.js)/);
  const file = m && path.join(DIST, "assets", `${m[1]}.map`);
  if (file && existsSync(file)) c = new SourceMapConsumer(JSON.parse(readFileSync(file, "utf8")));
  consumers.set(url, c);
  return c;
}
const srcCache = new Map();
function source(node) {
  if (srcCache.has(node.id)) return srcCache.get(node.id);
  const cf = node.callFrame;
  let s = cf.url ? cf.url.replace(BASE, "") : `(${cf.functionName || "native"})`;
  if (cf.url && cf.url.includes("/assets/")) {
    const c = consumer(cf.url);
    if (c && cf.lineNumber >= 0) {
      const o = c.originalPositionFor({ line: cf.lineNumber + 1, column: cf.columnNumber });
      if (o.source) s = o.source.replace(/^(\.\.\/)+/, "").replace(/.*node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?/, "npm:");
    }
  }
  if (cf.functionName === "__wgwSpikeJson") s = "json-wrapper";
  srcCache.set(node.id, s);
  return s;
}
const DATA = [
  /^npm:dexie/, /json-wrapper/, /src\/lib\/offline\//, /src\/lib\/jmap-client\//, /src\/lib\/api\//, /src\/lib\/live\//,
  /src\/lib\/cross-tab\//, /src\/lib\/traffic\//, /src\/lib\/versions\//, /src\/lib\/ics-import\//, /src\/lib\/mail\/.*(sync|store|cache|jmap)/i,
  /npm:(ical|vcard|ical\.js|tsdav|fast-xml|@?jmap)/i, /[-/](sync|db|store|cache|repository|bootstrap|paging)[-.a-z]*\.(ts|tsx)$/i, /-jmap[-.a-z]*\.ts$/i,
];
const DERIVE = [/src\/lib\/calendar-engine\//, /calendar-event-model\.ts$/, /^npm:rrule/, /dashboard-model\.ts$/, /src\/lib\/jmap-client\/mapping\//, /contacts-display-utils\.ts$/];
const REACT = [/^npm:react-dom/, /^npm:scheduler/, /^npm:react\//, /^npm:react-router/];
const classCache = new Map();
function classify(id) {
  if (classCache.has(id)) return classCache.get(id);
  let n = nodes.get(id);
  const leaf = n;
  let result = "other";
  const leafName = leaf?.callFrame.functionName;
  if (leafName === "(garbage collector)") result = "gc";
  else if (leafName === "(program)" || leafName === "(idle)" || leafName === "(root)") result = "other";
  else {
    let sawApp = false;
    while (n) {
      const s = source(n);
      if (DERIVE.some((r) => r.test(s))) { result = "derive"; break; }
      if (DATA.some((r) => r.test(s))) { result = "data"; break; }
      if (REACT.some((r) => r.test(s))) { result = "react"; break; }
      if (/^src\/|^npm:/.test(s)) sawApp = true;
      n = n.parent != null ? nodes.get(n.parent) : undefined;
    }
    if (!n) result = sawApp ? "other-app" : "other";
  }
  classCache.set(id, result);
  return result;
}
// nodes have parent? cpuProfile nodes in trace carry `parent`; fill if only children are given.
for (const n of nodes.values()) for (const c of n.children ?? []) if (nodes.get(c)) nodes.get(c).parent = n.id;

function breakdown(fromTs, toTs, tasks = longTasks) {
  const b = { tasks: 0, longMs: 0, tbt: 0, data: 0, derive: 0, react: 0, layout: 0, gc: 0, otherApp: 0, other: 0 };
  const byModule = new Map();
  const dataDetail = new Map();
  let si = 0;
  for (const t of tasks) {
    if (t.ts < fromTs || t.ts >= toTs) continue;
    b.tasks++;
    b.longMs += t.dur / 1000;
    b.tbt += Math.max(0, t.dur / 1000 - 50);
    const end = t.ts + t.dur;
    // Layout from merged intervals clipped to the task.
    let lay = 0;
    for (const [a, z] of layoutIv) { if (z <= t.ts) continue; if (a >= end) break; lay += Math.min(z, end) - Math.max(a, t.ts); }
    b.layout += lay / 1000;
    while (si < samples.length && samples[si][0] < t.ts) si++;
    let j = si;
    let jsDerive = 0, jsData = 0, jsReact = 0, jsGc = 0, jsApp = 0, jsOther = 0;
    while (j < samples.length && samples[j][0] < end) {
      const [ts, id] = samples[j];
      const next = j + 1 < samples.length ? Math.min(samples[j + 1][0], end) : end;
      const w = Math.min(next - ts, 2000); // cap a gap at 2 ms
      j++;
      if (inLayout(ts)) continue;
      const c = classify(id);
      if (c === "derive") jsDerive += w; else if (c === "data") jsData += w; else if (c === "react") jsReact += w; else if (c === "gc") jsGc += w; else if (c === "other-app") jsApp += w; else jsOther += w;
      if (c === "data") {
        let n = nodes.get(id); let caller = null; const leafSrc = source(n);
        while (n) { const s2 = source(n); if (/^src\//.test(s2)) { caller = s2; break; } n = n.parent != null ? nodes.get(n.parent) : undefined; }
        const k2 = `${leafSrc.startsWith("npm:dexie") ? "dexie" : leafSrc} <- ${caller}`;
        dataDetail.set(k2, (dataDetail.get(k2) ?? 0) + w);
      }
      if (c !== "other" && c !== "gc") {
        const s = source(nodes.get(id));
        const k = `${c}\t${s}`;
        byModule.set(k, (byModule.get(k) ?? 0) + w);
      }
    }
    b.data += jsData / 1000; b.derive += jsDerive / 1000; b.react += jsReact / 1000; b.gc += jsGc / 1000; b.otherApp += jsApp / 1000;
    b.other += Math.max(0, t.dur - lay - jsDerive - jsData - jsReact - jsGc - jsApp) / 1000;
  }
  for (const k of Object.keys(b)) b[k] = Math.round(b[k]);
  return { ...b, dataDetail: [...dataDetail.entries()].sort((a, z) => z[1] - a[1]).slice(0, 30).map(([k, v]) => ({ ms: Math.round(v / 1000), what: k })), topModules: [...byModule.entries()].sort((a, z) => z[1] - a[1]).slice(0, 40).map(([k, v]) => ({ ms: Math.round(v / 1000), what: k })) };
}

const result = {
  page: pageKey, rate: RATE, power, round: Number(round), readyMs, settleMs: SETTLE_MS, json: { ...jsonStats, ms: Math.round(jsonStats.ms) },
  samples: samples.length,
  toReady: breakdown(navStart, readyTs),
  whole: breakdown(navStart, Infinity),
  allTasksWhole: breakdown(navStart, Infinity, allTasks),
};
writeFileSync(path.join(outDir, `${pageKey}-${RATE}x-r${round}.json`), JSON.stringify(result, null, 1));
const w = result.whole;
const pct = (x) => (w.longMs ? Math.round((100 * x) / w.longMs) : 0);
console.log(`[${power}] ${pageKey} ${RATE}x r${round}: ready ${readyMs} ms; long tasks ${w.tasks} = ${w.longMs} ms (TBT ${w.tbt}); data ${w.data} (${pct(w.data)}%) derive ${w.derive} (${pct(w.derive)}%) react ${w.react} (${pct(w.react)}%) layout ${w.layout} (${pct(w.layout)}%) gc ${w.gc} app ${w.otherApp} other ${w.other}; json ${result.json.n} calls ${result.json.ms} ms ${Math.round(result.json.bytes / 1024)} KiB`);
