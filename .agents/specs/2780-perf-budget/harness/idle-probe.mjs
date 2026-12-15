// Idle probe: what keeps a settled screen busy.
// Usage: node idle-probe.mjs <origin> <distDir with .map files> <pageKey,...> [settleSec] [windowSec]
// Lists running CSS animations, and counts DOMParser / IndexedDB calls during the window
// with their (source-mapped) call sites.
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";
import { SourceMapConsumer } from "source-map";
import { PAGES_FOR_TRACE as PAGES } from "./pages.mjs";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const [origin, dist, keys, settle = "10", win = "15"] = process.argv.slice(2);

const hook = () => {
  window.__probe = { on: false, sites: {} };
  const note = (kind) => {
    if (!window.__probe.on) return;
    const frames = (new Error().stack || "").split("\n").slice(3, 9).map((l) => l.trim()).join(" | ");
    const k = `${kind} :: ${frames}`;
    window.__probe.sites[k] = (window.__probe.sites[k] || 0) + 1;
  };
  const wrap = (proto, name, kind) => {
    const orig = proto[name];
    if (!orig) return;
    proto[name] = function (...a) { note(kind); return orig.apply(this, a); };
  };
  wrap(DOMParser.prototype, "parseFromString", "DOMParser.parseFromString");
  wrap(document.implementation.constructor.prototype, "createHTMLDocument", "createHTMLDocument");
  for (const n of ["get", "getAll", "openCursor", "count", "put", "add", "delete", "getAllKeys"]) {
    wrap(IDBObjectStore.prototype, n, `IDBObjectStore.${n}`);
    wrap(IDBIndex.prototype, n, `IDBIndex.${n}`);
  }
  wrap(IDBDatabase.prototype, "transaction", "IDBDatabase.transaction");
};

const consumers = new Map();
async function mapFrame(s) {
  return s.replace(/\(?(https?:\/\/[^\s)]+\/assets\/([^\s):]+\.js)):(\d+):(\d+)\)?/g, (m, url, file, line, col) => {
    const c = consumers.get(file);
    if (!c) return `${file}:${line}:${col}`;
    const o = c.originalPositionFor({ line: +line, column: +col - 1 });
    return o.source ? `${o.source.replace(/^.*?(src\/|node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?)/, "")}:${o.line}${o.name ? ` ${o.name}` : ""}` : `${file}:${line}`;
  });
}

const profile = mkdtempSync(path.join(os.tmpdir(), "wgw-probe-"));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile, args: ["--no-first-run"] });
const page = await browser.newPage();
await page.setViewport({ width: 412, height: 823, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true });
await page.evaluateOnNewDocument(hook);
await page.goto(`${origin}/login`, { waitUntil: "networkidle2" });
await page.type('input[type="text"]', "admin");
await page.type('input[type="password"]', "storybook-dev");
await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 60_000 }), page.click('button[type="submit"]')]);
await new Promise((r) => setTimeout(r, 2000));
for (const key of keys.split(",")) {
  await page.goto(`${origin}${PAGES[key]}`, { waitUntil: "networkidle2", timeout: 120_000 });
  await new Promise((r) => setTimeout(r, +settle * 1000));
  const scripts = await page.evaluate(() => [...document.scripts].map((s) => s.src).filter(Boolean).concat(performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.endsWith(".js"))));
  for (const u of new Set(scripts)) {
    const file = u.split("/assets/")[1];
    if (!file || consumers.has(file)) continue;
    const mp = path.join(dist, "assets", `${file}.map`);
    if (existsSync(mp)) consumers.set(file, await new SourceMapConsumer(JSON.parse(readFileSync(mp, "utf8"))));
  }
  const anims = await page.evaluate(() => {
    const out = {};
    for (const a of document.getAnimations()) {
      const t = a.effect?.target;
      const timing = a.effect?.getComputedTiming?.();
      const desc = t ? `${t.tagName.toLowerCase()}.${String(t.className?.baseVal ?? t.className).trim().split(/\s+/).slice(0, 6).join(".")}` : "?";
      const k = `${a.animationName ?? a.constructor.name} iter=${timing?.iterations} dur=${timing?.duration} on ${desc} visible=${t ? t.getClientRects().length > 0 : "?"}`;
      out[k] = (out[k] || 0) + 1;
    }
    return out;
  });
  await page.evaluate(() => { window.__probe.sites = {}; window.__probe.on = true; });
  await new Promise((r) => setTimeout(r, +win * 1000));
  const sites = await page.evaluate(() => { window.__probe.on = false; return window.__probe.sites; });
  console.log(`===== ${key}: running animations (${Object.values(anims).reduce((a, b) => a + b, 0)})`);
  for (const [k, n] of Object.entries(anims).sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`${n}× ${k}`);
  console.log(`----- ${key}: calls in ${win} s`);
  const rows = Object.entries(sites).sort((a, b) => b[1] - a[1]).slice(0, 15);
  for (const [k, n] of rows) console.log(`${n}× ${await mapFrame(k)}`);
}
await browser.close();
rmSync(profile, { recursive: true, force: true });
