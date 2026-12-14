#!/usr/bin/env node
// Steady-state main-thread cost of an idle screen (perf budget, step 2).
// Mobile viewport, CPU throttled 4x via CDP, sign in, open the page, let it settle, then record a
// DevTools timeline trace for WINDOW seconds with nobody touching the page. Reports ms of main-thread
// self time per second, split like the DevTools Summary (scripting, style+layout, paint+composite,
// other), plus forced layouts (Layout inside script) and the top scripts by self time.
// Docs and Drive start the offline first sync on a fresh profile (every Doc downloaded once, one
// request per 3 s). For those keys the script waits until that sync has drained, reloads, and only
// then settles and traces; set FIRST_SYNC=1 to trace during the sync instead (report-only number).
// Usage: node idle-trace.mjs <origin> <outDir> <runs> <pageKey,...> [settleS] [windowS]
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";
import { PAGES_FOR_TRACE as PAGES } from "./pages.mjs";

const origin = process.argv[2] ?? "http://127.0.0.1:4872";
const outDir = process.argv[3] ?? "trace-out";
const runs = Number(process.argv[4] ?? 3);
const keys = (process.argv[5] ?? "home,chat").split(",");
const SETTLE = Number(process.argv[6] ?? 10);
const WINDOW = Number(process.argv[7] ?? 15);
const FIRST_SYNC_KEYS = new Set(["docs", "drive"]);
const TRACE_FIRST_SYNC = process.env.FIRST_SYNC === "1";
const SYNC_TIMEOUT_S = Number(process.env.SYNC_TIMEOUT_S ?? 900);
const ACCOUNT = process.env.ACCOUNT ?? "admin";

// The Docs body sync writes {running, total, synced, failed} to meta["docs:auto-sync:body-progress"]
// in IndexedDB `wgw-offline-<account>`. On Drive it runs after the file-content queue
// (runDriveOfflineSync), so it also marks the end of that queue. An aborted run writes
// running:false before its replacement sets running:true, so require the drained state to hold.
async function readBodySyncProgress(page) {
  return page.evaluate(async (dbName) => {
    const names = (await indexedDB.databases()).map((d) => d.name);
    if (!names.includes(dbName)) return null;
    return new Promise((resolve) => {
      const req = indexedDB.open(dbName);
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) { db.close(); resolve(null); return; }
        const get = db.transaction("meta", "readonly").objectStore("meta").get("docs:auto-sync:body-progress");
        get.onsuccess = () => { db.close(); try { resolve(get.result?.value ? JSON.parse(get.result.value) : null); } catch { resolve(null); } };
        get.onerror = () => { db.close(); resolve(null); };
      };
    });
  }, `wgw-offline-${ACCOUNT}`);
}

async function waitForFirstSync(page, key) {
  const end = Date.now() + SYNC_TIMEOUT_S * 1000;
  let stable = 0;
  while (Date.now() < end) {
    const p = await readBodySyncProgress(page);
    const drained = p && p.running === false && p.total > 0 && p.synced + p.failed === p.total;
    stable = drained ? stable + 1 : 0;
    if (stable >= 3) return p;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${key}: offline first sync did not drain within ${SYNC_TIMEOUT_S} s`);
}

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const SCRIPTING = new Set(["FunctionCall", "EvaluateScript", "v8.compile", "v8.compileModule", "V8.CompileCode", "v8.produceCache",
  "v8.evaluateModule", "TimerFire", "EventDispatch", "FireAnimationFrame", "FireIdleCallback", "RunMicrotasks", "v8.run",
  "V8.Execute", "XHRReadyStateChange", "XHRLoad", "MinorGC", "MajorGC", "GCEvent", "BlinkGC.AtomicPhase", "V8.GC_SCAVENGER",
  "ThreadState::performIdleLazySweep", "ProfileCall", "v8.callFunction", "ScheduledAction::execute", "PerformanceObserver::deliver",
  "ResizeObserver::BroadcastObservations", "HandlePostMessage", "WebSocketReceive", "ParseScriptOnBackground"]);
const STYLE_LAYOUT = new Set(["UpdateLayoutTree", "RecalculateStyles", "Layout", "InvalidateLayout", "ScheduleStyleRecalculation",
  "IntersectionObserverController::computeIntersections", "HitTest", "LayoutShift", "UpdateLayoutTree::Prepare"]);
const PAINT = new Set(["Paint", "PrePaint", "Layerize", "UpdateLayer", "CompositeLayers", "Commit", "PaintImage", "Decode Image",
  "UpdateLayerTree", "ImageDecodeTask", "Animation"]);
const classify = (n) => (SCRIPTING.has(n) ? "scripting" : STYLE_LAYOUT.has(n) ? "styleLayout" : PAINT.has(n) ? "paint" : null);

function analyze(events) {
  const meta = events.filter((e) => e.ph === "M" && e.name === "thread_name");
  const mains = meta.filter((e) => e.args?.name === "CrRendererMain").map((e) => `${e.pid}:${e.tid}`);
  // The page's main thread is the busiest CrRendererMain.
  const busy = new Map();
  for (const e of events) {
    const k = `${e.pid}:${e.tid}`;
    if (e.ph === "X" && e.name === "RunTask" && mains.includes(k)) busy.set(k, (busy.get(k) ?? 0) + e.dur);
  }
  const main = [...busy.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const ev = events.filter((e) => `${e.pid}:${e.tid}` === main && e.ph === "X" && typeof e.dur === "number")
    .sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const totals = { scripting: 0, styleLayout: 0, paint: 0, other: 0 };
  const byScript = new Map();
  let layouts = 0, forcedLayouts = 0, styleRecalcs = 0, tasks = 0, longTasks = 0, taskTime = 0;
  const stack = [];
  const t0 = ev[0]?.ts ?? 0;
  const t1 = ev.reduce((m, e) => Math.max(m, e.ts + e.dur), t0);
  for (const e of ev) {
    while (stack.length && stack.at(-1).end <= e.ts) {
      const done = stack.pop();
      totals[done.cat] += done.self;
      if (done.cat === "scripting" && done.url) byScript.set(done.url, (byScript.get(done.url) ?? 0) + done.self);
    }
    const parent = stack.at(-1);
    if (parent) parent.self -= e.dur;
    const own = classify(e.name);
    const cat = own ?? parent?.cat ?? "other";
    const url = e.args?.data?.url || e.args?.data?.stackTrace?.[0]?.url || (own === null ? parent?.url : null) || parent?.url || null;
    if (e.name === "RunTask" && !parent) { tasks += 1; taskTime += e.dur; if (e.dur > 50_000) longTasks += 1; }
    if (e.name === "Layout") { layouts += 1; if (stack.some((s) => s.cat === "scripting")) forcedLayouts += 1; }
    if (e.name === "UpdateLayoutTree" || e.name === "RecalculateStyles") styleRecalcs += 1;
    stack.push({ end: e.ts + e.dur, self: e.dur, cat: e.name === "RunTask" ? "other" : cat, url });
  }
  while (stack.length) {
    const done = stack.pop();
    totals[done.cat] += done.self;
    if (done.cat === "scripting" && done.url) byScript.set(done.url, (byScript.get(done.url) ?? 0) + done.self);
  }
  const secs = (t1 - t0) / 1e6 || 1;
  const per = (us) => +(us / 1000 / secs).toFixed(1);
  return {
    seconds: +secs.toFixed(1),
    msPerSec: { scripting: per(totals.scripting), styleLayout: per(totals.styleLayout), paint: per(totals.paint), other: per(totals.other), busy: per(taskTime) },
    perSec: { tasks: +(tasks / secs).toFixed(1), layouts: +(layouts / secs).toFixed(1), forcedLayouts: +(forcedLayouts / secs).toFixed(1), styleRecalcs: +(styleRecalcs / secs).toFixed(1) },
    longTasks,
    topScripts: [...byScript.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([u, us]) => ({ url: u.replace(origin, ""), msPerSec: per(us) })),
  };
}

async function signIn(page) {
  await page.goto(`${origin}/login`, { waitUntil: "networkidle2" });
  await page.type('input[type="text"]', "admin");
  await page.type('input[type="password"]', "storybook-dev");
  await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 60_000 }), page.click('button[type="submit"]')]);
  await new Promise((r) => setTimeout(r, 2000));
}

const LOAD_MAX = Number(process.env.LOAD_MAX ?? 0);
async function one(key, run) {
  if (LOAD_MAX) { const end = Date.now() + 15 * 60_000; while (os.loadavg()[0] > LOAD_MAX && Date.now() < end) await new Promise((r) => setTimeout(r, 10_000)); }
  const loadBefore = os.loadavg()[0];
  const profile = mkdtempSync(path.join(os.tmpdir(), "wgw-tr-"));
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, userDataDir: profile,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 412, height: 823, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true });
    await signIn(page);
    const cdp = await page.createCDPSession();
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.goto(`${origin}${PAGES[key]}`, { waitUntil: "networkidle2", timeout: 120_000 });
    if (FIRST_SYNC_KEYS.has(key) && !TRACE_FIRST_SYNC) {
      await waitForFirstSync(page, key);
      await page.reload({ waitUntil: "networkidle2", timeout: 120_000 });
    }
    await new Promise((r) => setTimeout(r, SETTLE * 1000));
    await page.tracing.start({ categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8.execute", "blink.user_timing", "toplevel", "disabled-by-default-v8.gc"] });
    await new Promise((r) => setTimeout(r, WINDOW * 1000));
    const buf = Buffer.from(await page.tracing.stop());
    const trace = JSON.parse(buf.toString());
    const events = trace.traceEvents ?? trace;
    writeFileSync(path.join(outDir, `${key}-${run}.trace.json`), buf);
    const s = { ...analyze(events), loadBefore, loadAfter: os.loadavg()[0] };
    writeFileSync(path.join(outDir, `${key}-${run}.summary.json`), JSON.stringify(s, null, 1));
    console.log(`${key} #${run} (load ${loadBefore.toFixed(1)}): ${JSON.stringify(s.msPerSec)} ${JSON.stringify(s.perSec)} long ${s.longTasks} top ${s.topScripts.slice(0, 2).map((t) => `${t.url} ${t.msPerSec}`).join(", ")}`);
  } finally {
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

mkdirSync(outDir, { recursive: true });
for (let run = 1; run <= runs; run++) for (const key of keys) {
  try { await one(key, run); } catch (e) { console.log(`${key} #${run}: FAILED ${e.message}`); }
}
