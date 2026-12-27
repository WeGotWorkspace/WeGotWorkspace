// SQLite WASM + FTS5 on OPFS (opfs-sahpool) in a dedicated worker, bare page, Playwright + Chrome for Testing.
// Usage: node run-sqlite.mjs 10000 [100000]
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module";
const require = createRequire("/Users/woutervroege/Sites/sabre-installer/packages/apps/package.json");
const { chromium } = require("playwright");
const DIR = path.dirname(new URL(import.meta.url).pathname);
const sizes = process.argv.slice(2).map(Number);
const mime = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".txt": "text/plain" };
const server = http.createServer((req, res) => { const p = path.join(DIR, new URL(req.url, "http://x").pathname); if (!p.startsWith(DIR) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { "content-type": mime[path.extname(p)] ?? "application/octet-stream" }); fs.createReadStream(p).pipe(res); });
await new Promise((r) => server.listen(18766, "127.0.0.1", r));
const URL_ = "http://127.0.0.1:18766/sqlite.html";
const userDataDir = fs.mkdtempSync(path.join(DIR, "profile-"));
const ctx = await chromium.launchPersistentContext(userDataDir, { headless: true, executablePath: process.env.HOME + "/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", args: ["--js-flags=--expose-gc"] });
const browser = ctx.browser();
const T = 3_600_000;

async function workerHeapMB() {
  const b = await browser.newBrowserCDPSession();
  const { targetInfos } = await b.send("Target.getTargets");
  const ws = targetInfos.filter((t) => t.type === "worker");
  const wt = ws[ws.length - 1];
  const { sessionId } = await b.send("Target.attachToTarget", { targetId: wt.targetId, flatten: false });
  let mid = 0; const pend = new Map();
  b.on("Target.receivedMessageFromTarget", (e) => { const m = JSON.parse(e.message); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise((r) => { const id = ++mid; pend.set(id, r); b.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) }); });
  await send("HeapProfiler.collectGarbage"); await send("HeapProfiler.collectGarbage");
  const u = (await send("Runtime.getHeapUsage")).result;
  await b.detach();
  return +(u.usedSize / 1048576).toFixed(1);
}
async function open(rate = 1) {
  const page = await ctx.newPage(); page.setDefaultTimeout(T);
  page.on("console", (m) => { if (m.type() === "error") console.error("console:", m.text()); });
  await page.goto(URL_); await page.waitForFunction(() => window.ready);
  if (rate !== 1) { const cdp = await ctx.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate }); }
  return page;
}
const log = (x) => { console.error(JSON.stringify(x)); return x; };
const results = { runs: [] };
for (const n of sizes) {
  const file = `/mail-${n}.db`;
  // 1. build in the worker (OPFS sahpool), laptop speed
  const A = await open();
  await A.evaluate(() => w.start());
  const run = { n, mode: "worker-opfs-sahpool-laptop" };
  run.init = await A.evaluate((file) => w.timed("init", { vfs: "sahpool", file }), file);
  run.build = await A.evaluate((n) => w.timed("build", { n }), n);
  run.memAfterBuild = { ...(await A.evaluate(() => w.call("memory"))), jsHeapMB: await workerHeapMB() };
  run.insert100 = await A.evaluate(() => w.call("insert100"));
  const sets = await A.evaluate((n) => w.call("pickTerms", n), n);
  run.sets = sets;
  run.queries = await A.evaluate((sets) => w.call("runQueries", sets), sets);
  run.queriesLimit200 = { "1-everymail": await A.evaluate(() => w.call("firstQuery", ["polyergic"], 200)) };
  run.mem = { ...(await A.evaluate(() => w.call("memory"))), jsHeapMB: await workerHeapMB() };
  run.disk = await A.evaluate(() => w.call("disk"));
  run.persistRequest = await A.evaluate(() => navigator.storage.persist());
  // 2. second tab while the first holds the pool
  const B = await open();
  await B.evaluate(() => w.start());
  const t0 = Date.now();
  run.secondTab = await B.evaluate((file) => w.call("init", { vfs: "sahpool", file }).then((r) => ({ ok: true, r }), (e) => ({ ok: false, error: String(e.message) })), file);
  run.secondTab.ms = Date.now() - t0;
  await B.close();
  await A.evaluate(() => w.call("close"));
  await A.close();
  log(run); results.runs.push(run);
  // 3. cold start: fresh page + worker, open the DB and run the first query
  for (const [label, terms] of [["rare", sets["1-rare"][0]], ["common", sets["1-common"][0]]]) {
    const C = await open();
    const t = await C.evaluate(async ([file, terms]) => {
      const t0 = performance.now(); w.start();
      const init = await w.call("init", { vfs: "sahpool", file });
      const q = await w.call("firstQuery", terms);
      return { ...init, ...q, totalMs: performance.now() - t0 };
    }, [file, terms]);
    const cold = log({ n, mode: "cold-start", label, terms, ...t, mem: { ...(await C.evaluate(() => w.call("memory"))), jsHeapMB: await workerHeapMB() } });
    results.runs.push(cold);
    await C.evaluate(() => w.call("close"));
    await C.close();
  }
  // 4. CPU-cost estimate for a phone: same code on the main thread, ":memory:" DB, 1x and 4x (Chrome cannot throttle workers)
  for (const rate of [1, 4]) {
    const D = await open(rate);
    const m = { n, mode: `main-thread-memory-${rate}x` };
    await D.evaluate(() => inline());
    m.init = await D.evaluate(() => core.init({ vfs: "memory" }));
    m.build = await D.evaluate((n) => core.build({ n }), n);
    m.insert100 = await D.evaluate(() => core.insert100());
    m.queries = await D.evaluate((sets) => core.runQueries(sets), sets);
    m.mem = await D.evaluate(() => core.memory());
    log(m); results.runs.push(m);
    await D.evaluate(() => core.close());
    await D.close();
  }
}
fs.writeFileSync(path.join(DIR, `results-sqlite-${sizes.join("-")}.json`), JSON.stringify(results, null, 2));
await ctx.close(); server.close();
fs.rmSync(userDataDir, { recursive: true, force: true });
console.error("done");
