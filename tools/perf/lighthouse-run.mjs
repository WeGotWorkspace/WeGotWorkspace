#!/usr/bin/env node
/**
 * Lighthouse runner (#3276). Pinned tools: npm `lighthouse` at the exact version in
 * tools/perf/package.json, on the Chromium build that the repo's pinned Playwright installs.
 * Preset: Lighthouse's default config, i.e. mobile form factor with simulated throttling
 * (150 ms RTT, 1.6 Mbps, 4x CPU), performance category only.
 *
 * Each run: a fresh Chromium profile → sign in through the login form (sign-in itself runs
 * signed out) → unregister the service worker, clear Cache Storage and the HTTP cache →
 * Lighthouse navigation with `disableStorageReset`, so the session survives and every byte
 * loads cold. Five runs per page by default, interleaved by round; the median counts.
 *
 * Usage: node tools/perf/lighthouse-run.mjs <out-dir>   (reads <out-dir>/seed.json)
 * Env: PERF_BASE, PERF_RUNS (default 5), PERF_PAGES, PERF_CHROME.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { measurementProblem, summarizeLhr } from "./lighthouse-summary.mjs";
import { chromeOptions, selectPages } from "./pages.mjs";
import { resetBudget } from "./ready-run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const BASE = process.env.PERF_BASE ?? "http://127.0.0.1:4180";
const RUNS = Number(process.env.PERF_RUNS ?? 5);

export const LIGHTHOUSE_FLAGS = Object.freeze({
  output: "json",
  logLevel: "error",
  onlyCategories: ["performance"],
});

async function loadLighthouse() {
  try {
    return (await import(createRequire(path.join(here, "package.json")).resolve("lighthouse"))).default;
  } catch {
    throw new Error("Lighthouse is not installed: run `npm ci --ignore-scripts --prefix tools/perf` first.");
  }
}

async function signIn(page) {
  await page.goto(`${BASE}/login`);
  await page.locator('input[name="username"]').fill("admin");
  await page.locator('input[name="password"]').fill("storybook-dev");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
  await page.waitForTimeout(3000);
  await page.evaluate(async () => {
    for (const r of (await navigator.serviceWorker?.getRegistrations?.()) ?? []) await r.unregister();
    for (const k of (await caches?.keys?.()) ?? []) await caches.delete(k);
  });
  await page.goto("about:blank");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
}

async function one(chromium, lighthouse, page, seed, run, port, outDir) {
  resetBudget();
  const profile = mkdtempSync(path.join(os.tmpdir(), "wgw-perf-lh-"));
  // The default (persistent) context: Lighthouse opens its tab in the same profile, so the
  // session in localStorage carries over. Not Playwright's incognito-like newContext().
  const context = await chromium.launchPersistentContext(profile, {
    ...chromeOptions(),
    args: [`--remote-debugging-port=${port}`, "--no-first-run", "--no-default-browser-check"],
  });
  try {
    const tab = context.pages()[0] ?? (await context.newPage());
    if (!page.signedOut) await signIn(tab);
    const url = `${BASE}${page.route(seed)}`;
    const result = await lighthouse(url, { ...LIGHTHOUSE_FLAGS, port, disableStorageReset: !page.signedOut });
    const lhr = result.lhr;
    writeFileSync(path.join(outDir, "raw", `${page.key}-${run}.json.gz`), gzipSync(JSON.stringify(lhr)));
    const s = { page: page.key, run, url: page.route(seed), lighthouse: lhr.lighthouseVersion, chrome: lhr.environment?.hostUserAgent ?? null, loadavg: os.loadavg()[0], ...summarizeLhr(lhr) };
    // A run that did not measure a cold, signed-in load counts as an error, not as a fast page.
    const problem = measurementProblem(s, page);
    if (problem) s.error = problem;
    writeFileSync(path.join(outDir, `${page.key}-${run}.json`), JSON.stringify(s, null, 1));
    return s;
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function main() {
  const outRoot = process.argv[2];
  if (!outRoot) throw new Error("usage: node tools/perf/lighthouse-run.mjs <out-dir>");
  const seed = JSON.parse(readFileSync(path.join(outRoot, "seed.json"), "utf8"));
  const { pages, skipped } = selectPages(seed, process.env.PERF_PAGES);
  for (const s of skipped) console.log(`[perf-lh] skipped ${s}`);
  const lighthouse = await loadLighthouse();
  const { chromium } = createRequire(path.join(repoRoot, "packages/apps/package.json"))("playwright");
  const outDir = path.join(outRoot, "lighthouse");
  mkdirSync(path.join(outDir, "raw"), { recursive: true });
  let port = 9300;
  for (let run = 1; run <= RUNS; run++) {
    for (const page of pages) {
      port = port >= 9399 ? 9301 : port + 1;
      try {
        const s = await one(chromium, lighthouse, page, seed, run, port, outDir);
        console.log(`[perf-lh] ${page.key} #${run}: score ${s.score} lcp ${s.lcp} tbt ${s.tbt} cls ${s.cls} js ${s.jsWireKiB} KiB${s.error ? ` (not counted: ${s.error})` : ""}`);
      } catch (e) {
        const error = String(e).split("\n")[0].slice(0, 300);
        writeFileSync(path.join(outDir, `${page.key}-${run}.json`), JSON.stringify({ page: page.key, run, error }, null, 1));
        console.log(`[perf-lh] ${page.key} #${run}: ERROR ${error}`);
      }
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
