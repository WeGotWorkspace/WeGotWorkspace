#!/usr/bin/env node
// Source-mapped CPU profile of a page load or an idle window (attribution for hot spots).
// Mobile viewport, CPU 4x. mode=load: profile from navigation to settle. mode=idle: settle, then profile WINDOW s.
// Usage: node cpu-profile.mjs <origin> <distDir> <outDir> <pageKey> <load|idle> [windowS]
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";
import { SourceMapConsumer } from "source-map";
import { PAGES_FOR_TRACE as PAGES } from "./pages.mjs";

const [origin, dist, outDir, key, mode = "load", win = "15"] = process.argv.slice(2);
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
mkdirSync(outDir, { recursive: true });

const profileDir = mkdtempSync(path.join(os.tmpdir(), "wgw-prof-"));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profileDir, args: ["--no-first-run"] });
let profile;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 823, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true });
  await page.goto(`${origin}/login`, { waitUntil: "networkidle2" });
  await page.type('input[type="text"]', "admin");
  await page.type('input[type="password"]', "storybook-dev");
  await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 60_000 }), page.click('button[type="submit"]')]);
  await new Promise((r) => setTimeout(r, 2000));
  await page.goto("about:blank");
  const cdp = await page.createCDPSession();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  if (mode === "load") await cdp.send("Profiler.start");
  await page.goto(`${origin}${PAGES[key]}`, { waitUntil: "networkidle2", timeout: 120_000 });
  await new Promise((r) => setTimeout(r, (mode === "load" ? 3 : Number(process.env.SETTLE ?? 10)) * 1000));
  if (mode === "idle") { await cdp.send("Profiler.start"); await new Promise((r) => setTimeout(r, Number(win) * 1000)); }
  ({ profile } = await cdp.send("Profiler.stop"));
} finally {
  await browser.close();
  rmSync(profileDir, { recursive: true, force: true });
}
const tag = `${key}-${mode}${process.env.TAG ?? ""}`;
writeFileSync(path.join(outDir, `${tag}.cpuprofile`), JSON.stringify(profile));

// Self time per node.
const dt = new Map();
for (let i = 0; i < profile.samples.length; i++) dt.set(profile.samples[i], (dt.get(profile.samples[i]) ?? 0) + (profile.timeDeltas[i] ?? 0));
const consumers = new Map();
async function consumer(url) {
  if (consumers.has(url)) return consumers.get(url);
  let c = null;
  const m = url.match(/\/assets\/([^/?#]+\.js)/);
  const file = m && path.join(dist, "assets", `${m[1]}.map`);
  if (file && existsSync(file)) c = await new SourceMapConsumer(JSON.parse(readFileSync(file, "utf8")));
  consumers.set(url, c);
  return c;
}
const byModule = new Map();
const byFn = new Map();
let total = 0;
for (const n of profile.nodes) {
  const us = dt.get(n.id) ?? 0;
  if (!us) continue;
  total += us;
  const cf = n.callFrame;
  let mod = cf.url ? cf.url.replace(origin, "") : `(${cf.functionName || "native"})`;
  let fn = cf.functionName || "(anon)";
  const c = cf.url ? await consumer(cf.url) : null;
  if (c && cf.lineNumber >= 0) {
    const o = c.originalPositionFor({ line: cf.lineNumber + 1, column: cf.columnNumber });
    if (o.source) {
      mod = o.source.replace(/^(\.\.\/)+/, "").replace(/.*node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?/, "npm:");
      fn = `${o.name ?? fn} (${mod}:${o.line})`;
    }
  }
  byModule.set(mod, (byModule.get(mod) ?? 0) + us);
  byFn.set(fn, (byFn.get(fn) ?? 0) + us);
}
const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ ms: Math.round(v / 1000), what: k }));
const out = { key, mode, totalMs: Math.round(total / 1000), modules: top(byModule, 30), functions: top(byFn, 30) };
writeFileSync(path.join(outDir, `${tag}.attrib.json`), JSON.stringify(out, null, 1));
console.log(`${key} ${mode}: total ${out.totalMs} ms`);
for (const r of out.modules.slice(0, 18)) console.log(`  ${String(r.ms).padStart(6)}  ${r.what}`);
console.log("  -- functions");
for (const r of out.functions.slice(0, 15)) console.log(`  ${String(r.ms).padStart(6)}  ${r.what}`);
