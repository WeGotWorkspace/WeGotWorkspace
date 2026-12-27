// Bare-page client bench, driven by Playwright (Chrome for Testing 161).
// laptop: current filter on main thread, MiniSearch/FlexSearch in a worker (heap read from the worker target).
// phone-4x: Chrome cannot throttle workers, so the same index code runs on the 4x-throttled main thread;
//           add the measured worker round trip to get the worker figure.
// Usage: node run.mjs 10000 [100000]
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module";
const require = createRequire("/Users/woutervroege/Sites/sabre-installer/packages/apps/package.json");
const { chromium } = require("playwright");
const DIR = path.dirname(new URL(import.meta.url).pathname);
const sizes = process.argv.slice(2).map(Number);
fs.writeFileSync(path.join(DIR, "index.html"), '<!doctype html><meta charset="utf-8"><title>bench</title><script src="/node_modules/minisearch/dist/umd/index.js"></script><script src="/node_modules/flexsearch/dist/flexsearch.bundle.min.js"></script><script src="/index-core.js"></script><script src="/page.js"></script>');
const server = http.createServer((req, res) => { const p = path.join(DIR, new URL(req.url, "http://x").pathname); if (!p.startsWith(DIR) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { "content-type": p.endsWith(".html") ? "text/html" : p.endsWith(".js") ? "text/javascript" : "text/plain" }); fs.createReadStream(p).pipe(res); });
await new Promise((r) => server.listen(18765, "127.0.0.1", r));
const userDataDir = fs.mkdtempSync(path.join(DIR, "profile-"));
const ctx = await chromium.launchPersistentContext(userDataDir, { headless: true, executablePath: process.env.HOME + "/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", args: ["--js-flags=--expose-gc"] });
const browser = ctx.browser();
process.on("exit", () => { try { server.close(); } catch {} });

const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const at = (p) => s[Math.min(s.length - 1, Math.round(p * (s.length - 1)))]; return { median: +at(0.5).toFixed(2), p95: +at(0.95).toFixed(2), max: +s[s.length - 1].toFixed(2), n: s.length }; };
const byK = (keys) => Object.fromEntries([1, 2, 3].map((k) => [k, stats(keys.filter((x) => x.k === k).map((x) => x.ms))]));
function queries(n) {
  const lines = fs.readFileSync(path.join(DIR, `client-threads-${n}.jsonl`), "utf8").split("\n").filter(Boolean);
  let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const out = [];
  for (const k of [1, 2, 3]) for (let j = 0; j < 2; j++) {
    const t = JSON.parse(lines[Math.floor(rnd() * lines.length)]);
    const words = t.subject.toLowerCase().split(/\s+/).filter((w) => w.length >= 5);
    const [first, last] = (t.messages[0].from.name ?? "x y").toLowerCase().split(" ");
    out.push({ k, q: k === 1 ? words[0] : k === 2 ? `${last} ${words[0]}` : `${words[0]} ${words[1] ?? words[0]} ${first}` });
  }
  return out;
}
async function pageHeap(cdp) { await cdp.send("HeapProfiler.collectGarbage"); await cdp.send("HeapProfiler.collectGarbage"); return (await cdp.send("Runtime.getHeapUsage")).usedSize; }
async function workerHeap() {
  const b = await browser.newBrowserCDPSession();
  const { targetInfos } = await b.send("Target.getTargets");
  const wt = targetInfos.find((t) => t.type === "worker");
  const { sessionId } = await b.send("Target.attachToTarget", { targetId: wt.targetId, flatten: false });
  let mid = 0; const pend = new Map();
  b.on("Target.receivedMessageFromTarget", (e) => { const m = JSON.parse(e.message); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const wsend = (method, params = {}) => new Promise((r) => { const id = ++mid; pend.set(id, r); b.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) }); });
  await wsend("HeapProfiler.collectGarbage"); await wsend("HeapProfiler.collectGarbage");
  const used = (await wsend("Runtime.getHeapUsage")).result.usedSize;
  await b.detach();
  return used;
}
const results = { chrome: browser?.version?.() ?? "chrome-for-testing-161", runs: [] };
const T = 3_600_000;
for (const n of sizes) {
  const qs = queries(n);
  results.runs.push({ n, queries: qs });
  { const p = await ctx.newPage(); await p.goto("http://127.0.0.1:18765/index.html"); console.error("seed", n, JSON.stringify(await p.evaluate((n) => bench.seed(n), n))); await p.close(); }
  for (const [profile, rate] of [["laptop", 1], ["phone-4x", 4]]) {
    for (const mode of (process.env.MODES ? process.env.MODES.split(",") : ["filter", "minisearch", "minisearch-json", "flexsearch"])) {
      const page = await ctx.newPage(); page.setDefaultTimeout(T);
      await page.goto("http://127.0.0.1:18765/index.html");
      const cdp = await ctx.newCDPSession(page);
      const base = await pageHeap(cdp);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      const run = { n, profile, mode, spinMainMs: (await page.evaluate(() => bench.spinMain())).ms };
      if (mode === "filter") {
        Object.assign(run, await page.evaluate((n) => bench.loadFilter(n), n));
        run.pageHeapMB = +(((await pageHeap(cdp)) - base) / 1048576).toFixed(1);
        const keys = await page.evaluate((qs) => bench.filterKeys(qs), qs);
        run.keystroke = byK(keys); run.keystrokeAll = stats(keys.map((x) => x.ms)); run.hits = keys.map((x) => x.hits);
      } else if (rate === 1) {
        Object.assign(run, await page.evaluate(([m, n]) => bench.startWorker(m, n), [mode, n]));
        run.workerHeapMB = +((await workerHeap()) / 1048576).toFixed(1);
        run.pageHeapMB = +(((await pageHeap(cdp)) - base) / 1048576).toFixed(1);
        run.echoMs = await page.evaluate(() => bench.echoRoundTrip());
        if (mode === "minisearch") run.persist = await page.evaluate((n) => bench.persist(n), n);
        const keys = await page.evaluate((qs) => bench.workerKeys(qs), qs);
        run.keystroke = byK(keys); run.keystrokeAll = stats(keys.map((x) => x.ms)); run.hits = keys.map((x) => x.hits);
      } else {
        run.note = "index code on the 4x-throttled main thread (Chrome cannot throttle workers)";
        Object.assign(run, await page.evaluate(([m, n]) => bench.inlineStart(m, n), [mode, n]));
        const keys = await page.evaluate((qs) => bench.inlineKeys(qs), qs);
        run.keystroke = byK(keys); run.keystrokeAll = stats(keys.map((x) => x.ms)); run.hits = keys.map((x) => x.hits);
      }
      console.error(JSON.stringify({ ...run, hits: undefined }));
      results.runs.push(run);
      await page.close();
    }
  }
}
fs.writeFileSync(path.join(DIR, `results-${sizes.join("-")}${process.env.MODES ? "-" + process.env.MODES : ""}.json`), JSON.stringify(results, null, 2));
await ctx.close(); server.close();
fs.rmSync(userDataDir, { recursive: true, force: true });
console.error("done");
