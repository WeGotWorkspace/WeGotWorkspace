// Spike driver: runs the local-first import in a real (headless) Chromium against an own stack.
// usage: node run-e2e.mjs <scenario> <fixture.vcf> [--base http://127.0.0.1:5490] [--out results.json]
//   scenarios: online | offline | reload | twotab | reimport-device | reimport-fresh
import { chromium } from "../../packages/apps/node_modules/@playwright/test/index.mjs";
import { execSync } from "node:child_process";
import { writeFileSync, readFileSync, statSync } from "node:fs";

const [scenario, fixture, ...rest] = process.argv.slice(2);
const arg = (n, d) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : d; };
const BASE = arg("--base", "http://127.0.0.1:5490");
const OUT = arg("--out", `/private/tmp/claude-501/s/820412490578/scratchpad/result-${scenario}.json`);
const USER = arg("--user", "admin");
const PASS = "storybook-dev";
const STORAGE = arg("--storage", ""); // reuse a user-data-dir to keep IndexedDB between runs

async function token() {
  const r = await fetch(`${BASE}/api/v1/auth/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: USER, password: PASS }) });
  if (!r.ok) throw new Error(`login ${r.status} ${await r.text()}`);
  const setCookie = r.headers.getSetCookie().find((c) => c.startsWith("wgw_refresh="));
  const value = setCookie.split(";")[0].slice("wgw_refresh=".length);
  const j = await r.json();
  return { access: j.access_token, refresh: value };
}

async function serverCardCount(access) {
  // JMAP via the proxy: session -> ContactCard/query
  const s = await (await fetch(`${BASE}/api/v1/jmap/session`, { headers: { Authorization: `Bearer ${access}` } })).json();
  const accountId = Object.values(s.primaryAccounts)[0];
  const r = await (await fetch(s.apiUrl.startsWith("http") ? s.apiUrl : `${BASE}${s.apiUrl}`, { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:contacts"], methodCalls: [["ContactCard/query", { accountId, calculateTotal: true, limit: 1 }, "a"]] }) })).json();
  return r.methodResponses[0][1].total ?? r.methodResponses[0][1].ids?.length;
}

let USERDIR = "";
function treeRssMb() {
  // every process of this browser carries its own user-data-dir (or inherits it from the main process, whose children we find via ppid)
  try {
    const rows = execSync("ps -axo pid=,ppid=,rss=,command=", { encoding: "utf8" }).trim().split("\n").map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/); return m ? { pid: +m[1], ppid: +m[2], rss: +m[3], cmd: m[4] } : null; }).filter(Boolean);
    const root = rows.filter((r) => r.cmd.includes(`--user-data-dir=${USERDIR}`) && !r.cmd.includes("--type="));
    const ids = new Set(root.map((r) => r.pid));
    let grew = true; while (grew) { grew = false; for (const r of rows) if (!ids.has(r.pid) && ids.has(r.ppid)) { ids.add(r.pid); grew = true; } }
    return rows.filter((r) => ids.has(r.pid)).reduce((a, r) => a + r.rss, 0) / 1024;
  } catch { return 0; }
}

const t = await token();
const before = await serverCardCount(t.access);
console.error(`server cards before: ${before}`);

const userDir = STORAGE || `/private/tmp/claude-501/s/820412490578/scratchpad/profile-${scenario}-${Date.now()}`;
USERDIR = userDir;
const ctx = await chromium.launchPersistentContext(userDir, { args: ["--enable-precise-memory-info"], baseURL: BASE, viewport: { width: 1280, height: 900 } });
const browser = ctx;
await ctx.clearCookies();
await ctx.addCookies([{ name: "wgw_refresh", value: t.refresh, domain: new URL(BASE).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict", secure: false }]);
await ctx.addInitScript(([access]) => {
  try {
    if (!localStorage.getItem("wgw.api.access_token")) {
      localStorage.setItem("wgw.api.access_token", access);
      localStorage.setItem("wgw.api.session_kind", "member");
    }
    localStorage.setItem("wgw.spike.localFirstImport", "1");
  } catch {}
  // responsiveness probes
  window.__long = [];
  window.__longAt = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__long.push(Math.round(e.duration)); window.__longAt.push([Math.round(performance.timeOrigin + e.startTime), Math.round(e.duration)]); } }).observe({ entryTypes: ["longtask"] }); } catch {}
  window.__frames = []; let last = performance.now();
  const loop = (n) => { window.__frames.push(Math.round(n - last)); last = n; if (window.__frames.length > 20000) window.__frames.splice(0, 10000); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}, [t.access]);

const requests = [];
const track = (page, tag) => page.on("request", (r) => { if (r.url().includes("/api/v1/")) requests.push({ t: Date.now(), tag, m: r.method(), u: r.url().replace(BASE, "").split("?")[0], b: (r.postData() || "").slice(0, 160), ids: ((r.postData() || "").match(/ContactCard\/get[^]*?"ids":\[([^\]]*)\]/) || [])[1]?.split(",").length ?? null }); });

const page = await ctx.newPage();
if (process.env.DEBUG_PAGE) { page.on("pageerror", (e) => console.error("PAGEERROR", e.message)); page.on("console", (m) => { if (m.type() === "error") console.error("CONSOLE", m.text().slice(0, 300)); }); page.on("requestfailed", (r) => console.error("REQFAILED", r.url().slice(0, 150), r.failure()?.errorText)); }
track(page, "tab1");
const t0 = Date.now();
await page.goto("/contacts/all");
await page.waitForSelector("[data-list-item-id], .contacts-list-panel__loading, [data-testid='empty']", { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(2500);
console.error("app ready", Date.now() - t0, "ms");

const cdp = await ctx.newCDPSession(page);
const sample = async (p) => {
  await cdp.send("HeapProfiler.collectGarbage").catch(() => {});
  const heap = await p.evaluate(() => performance.memory?.usedJSHeapSize ?? 0).catch(() => 0);
  return { t: Date.now(), heapMb: heap / 1048576, rssMb: treeRssMb() };
};
const samples = [];
const sampler = setInterval(async () => { try { samples.push(await sample(page)); } catch {} }, 2500);

const readRecord = (p) => p.evaluate(() => window.__importRecord?.()).catch(() => null);
const countText = async (p) => (await p.locator(".view-header__title-count").first().textContent().catch(() => null)) ?? "";

if (scenario === "offline") await ctx.setOffline(true);

// start the import through the real UI
const fileName = fixture.split("/").pop();
const importStart = Date.now();
await page.locator('input[type="file"]').first().setInputFiles({ name: fileName, mimeType: "text/vcard", buffer: readFileSync(fixture) });
try { await page.getByRole("button", { name: "Import", exact: true }).click({ timeout: 60000 }); } catch (e) { await page.screenshot({ path: "/private/tmp/claude-501/s/820412490578/scratchpad/import-click-fail.png" }); console.error("BUTTONS", JSON.stringify((await page.locator("button").allTextContents()).map((t) => t.trim()).filter(Boolean).slice(0, 40))); console.error("DIALOG", (await page.locator("[role=dialog]").allTextContents()).join(" | ").slice(0, 600)); throw e; }

let firstVisibleMs = null, firstCountMs = null;
const baseCount = await countText(page);
const events = [];
let page2 = null;
let reloaded = false;
const deadline = Date.now() + 25 * 60_000;
let lastPhase = "";
while (Date.now() < deadline) {
  let rec = await readRecord(page);
  if (rec && rec.startedAt < importStart - 2000) rec = null; // stale record of an earlier import on this device
  const c = await countText(page);
  if (rec && firstVisibleMs === null && rec.firstVisibleAt) firstVisibleMs = rec.firstVisibleAt - importStart;
  if (firstCountMs === null && c && c !== baseCount) firstCountMs = Date.now() - importStart;
  if (rec && rec.phase !== lastPhase) { lastPhase = rec.phase; events.push({ at: Date.now() - importStart, phase: rec.phase, rec }); console.error("phase", rec.phase, Date.now() - importStart, "ms", JSON.stringify(rec)); }
  if (rec) console.error(`  ${((Date.now() - importStart) / 1000).toFixed(0)}s ${rec.phase} saved=${rec.saved} synced=${rec.synced} failed=${rec.failedLocal}+${rec.failedServer} skipped=${rec.skipped} list=${c}`);
  if (scenario === "offline" && rec?.phase === "syncing" && !reloaded) {
    reloaded = true;
    events.push({ at: Date.now() - importStart, note: "offline saved; going online" });
    // stay offline a bit with everything saved: verify list while offline
    await page.waitForTimeout(8000);
    events.push({ at: Date.now() - importStart, offlineListCount: await countText(page), rowsInDom: await page.locator("[data-list-item-id]").count(), chip: await page.getByTestId("import-status-chip").textContent().catch(() => null) });
    await ctx.setOffline(false);
  }
  if (scenario === "reload" && rec && rec.phase === "syncing" && rec.synced > rec.total * 0.3 && !reloaded) {
    reloaded = true;
    events.push({ at: Date.now() - importStart, note: "reload", recBefore: rec });
    await page.reload();
    await page.waitForTimeout(3000);
    console.error("reloaded");
  }
  if (scenario === "reload-saving" && rec && rec.phase === "saving" && rec.saved > rec.total * 0.15 && !reloaded) {
    reloaded = true;
    events.push({ at: Date.now() - importStart, note: "reload during saving", recBefore: rec });
    await page.reload();
    await page.waitForTimeout(3000);
  }
  if (scenario === "twotab" && rec && rec.phase === "syncing" && rec.synced > rec.total * 0.2 && !page2) {
    page2 = await ctx.newPage(); track(page2, "tab2");
    await page2.goto("/contacts/all");
    await page2.waitForTimeout(4000);
    events.push({ at: Date.now() - importStart, note: "tab2 opened", tab2Chip: await page2.locator("[data-testid=import-status-chip]").textContent().catch(() => null), tab2Count: await countText(page2) });
  }
  if (rec && rec.phase === "done") break;
  await page.waitForTimeout((scenario === "offline" && !reloaded) || scenario === "reload-saving" ? 150 : 2000);
}
const doneMs = Date.now() - importStart;
clearInterval(sampler);
const rec = await readRecord(page);
const baseHeapMb = samples[0]?.heapMb ?? 0;
const longTasks = await page.evaluate(() => ({ long: window.__long, longAt: window.__longAt, frames: window.__frames.slice(-20000) }));
const idb = await page.evaluate(async () => { const e = await navigator.storage.estimate(); return { usage: e.usage, idb: e.usageDetails?.indexedDB ?? null }; });
const log = await page.evaluate(() => ({ batches: window.__batchLog ?? [], saved: (window.__importLog ?? []) }));
const after = await serverCardCount((await token()).access);
const sets = requests.filter((r) => r.b.includes("ContactCard/set"));
const byTag = (tag) => requests.filter((r) => r.tag === tag && r.b.includes("ContactCard/set")).length;
const lt = longTasks.long; const fr = longTasks.frames.filter((x) => x < 5000);
const peakHeap = Math.max(0, ...samples.map((s) => s.heapMb)), peakRss = Math.max(0, ...samples.map((s) => s.rssMb));
const times = requests.map((r) => r.t).sort((a, b) => a - b);
let maxPerMin = 0; for (let i = 0; i < times.length; i++) { let j = i; while (j < times.length && times[j] - times[i] < 60000) j++; maxPerMin = Math.max(maxPerMin, j - i); }
const result = {
  maxRequestsInAnyMinute: maxPerMin,
  scenario, fixture: fileName, fixtureBytes: statSync(fixture).size,
  firstVisibleMs, firstCountMs, doneMs, record: rec, events,
  serverCardsBefore: before, serverCardsAfter: after,
  baselineJsHeapMb: +baseHeapMb.toFixed(1), peakJsHeapMb: +peakHeap.toFixed(1), peakBrowserRssMb: +peakRss.toFixed(1),
  idb, longTasksTop: longTasks.longAt.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([at, d]) => ({ afterStartMs: at - importStart, ms: d })), longTasks: { count: lt.length, maxMs: Math.max(0, ...lt), over100: lt.filter((x) => x > 100).length, totalMs: lt.reduce((a, b) => a + b, 0) },
  frames: { n: fr.length, maxGapMs: Math.max(0, ...fr), over200: fr.filter((x) => x > 200).length },
  requestsTimeline: requests.filter((r) => r.b.includes('ContactCard')).map((r) => ({ at: r.t - importStart, k: (r.b.match(/"(ContactCard\/[a-zA-Z]+)"/) || [])[1], ids: r.ids })).slice(0, 80), requests: { total: requests.length, contactCardSet: sets.length, tab1Sets: byTag("tab1"), tab2Sets: byTag("tab2"), byUrl: Object.entries(requests.reduce((m, r) => { const k = `${r.m} ${r.u} ${(r.b.match(/"(ContactCard\/[a-zA-Z]+|AddressBook\/[a-zA-Z]+)"/) || [])[1] || ""}`; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 12) },
  batch: { n: log.batches.length, avgMs: log.batches.length ? Math.round(log.batches.reduce((a, b) => a + b.ms, 0) / log.batches.length) : 0, maxMs: Math.max(0, ...log.batches.map((b) => b.ms)) },
  saveTimings: log.saved.find((x) => x[1] === "saved")?.[2] ?? null,
};
console.log(JSON.stringify(result, null, 2));
writeFileSync(OUT, JSON.stringify(result, null, 2));
await browser.close();
