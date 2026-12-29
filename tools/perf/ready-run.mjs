#!/usr/bin/env node
/**
 * `ready` runner (#3276): how long each view takes until the user's own content shows, plus the
 * requests per load and (in a separate pass) the React renders per load.
 *
 * Per page and round: a fresh browser context (no service worker, no IndexedDB), signed in
 * with a token like the e2e helpers; open the page and wait for its `ready` selector (pages.mjs).
 * That is the cold load. Then a reload in the same context: the warm load (service worker and
 * IndexedDB filled). Rounds are interleaved (every page once, then again), so drift on the host
 * spreads over every page. The render pass is one extra round with the React hook on: walking
 * the fiber tree costs main-thread time, so it never shares a load with a timed one.
 *
 * Usage: node tools/perf/ready-run.mjs <out-dir>   (reads <out-dir>/seed.json)
 * Env: PERF_BASE (app origin), PERF_RUNS (default 5), PERF_PAGES (comma list), PERF_CHROME
 * (Chromium binary; default Playwright's own), PERF_RENDERS=0 to skip the render pass.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromeOptions, selectPages } from "./pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const { chromium } = createRequire(path.join(repoRoot, "packages/apps/package.json"))("playwright");
const PROBE = readFileSync(path.join(here, "probe.js"), "utf8");
const BASE = process.env.PERF_BASE ?? "http://127.0.0.1:4180";
const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const RUNS = Number(process.env.PERF_RUNS ?? 5);
const READY_TIMEOUT = Number(process.env.PERF_READY_TIMEOUT_MS ?? 60_000);
const SETTLE_MS = 3000;

export function resetBudget() {
  try {
    execFileSync("php", ["artisan", "wgw:e2e-reset-api-budget", "admin", "member"], {
      cwd: path.join(repoRoot, "packages/api"),
      stdio: "ignore",
    });
  } catch {
    // Not a local checkout (or no PHP): the runner still works, it may hit the API budget.
  }
}

async function signIn() {
  const res = await fetch(`${API}/api/v1/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "storybook-dev" }),
  });
  if (!res.ok) throw new Error(`sign-in: ${res.status} ${await res.text()}`);
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  return { token: (await res.json()).access_token, refresh: cookie?.split(";")[0].slice("wgw_refresh=".length) ?? null };
}

async function newContext(browser, page, renders) {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1400, height: 900 } });
  if (!page.signedOut) {
    const { token, refresh } = await signIn();
    if (refresh) {
      await context.addCookies([
        { name: "wgw_refresh", value: refresh, domain: new URL(BASE).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" },
      ]);
    }
    await context.addInitScript((t) => {
      localStorage.setItem("wgw.api.access_token", t);
      localStorage.setItem("wgw.api.session_kind", "member");
    }, token);
  }
  if (renders) await context.addInitScript("window.__PERF_RENDERS = true;");
  await context.addInitScript(PROBE);
  return context;
}

/** Requests that reach the server: service-worker fetches count, service-worker cache hits do not. */
function meter(context) {
  let hits = [];
  const settle = async (request, failed) => {
    if (!request.serviceWorker()) {
      const response = failed ? null : await request.response().catch(() => null);
      if (response?.fromServiceWorker()) return;
    }
    const url = new URL(request.url());
    if (!url.protocol.startsWith("http")) return;
    const asset = url.pathname.startsWith("/assets/") || /\.(js|css|woff2?|png|svg|ico|webmanifest|json)$/.test(url.pathname) && !url.pathname.startsWith("/api/");
    hits.push({ key: `${request.method()} ${url.pathname}${url.search}`, asset });
  };
  context.on("requestfinished", (r) => void settle(r, false));
  context.on("requestfailed", (r) => void settle(r, true));
  return () => {
    const taken = hits;
    hits = [];
    const api = taken.filter((h) => !h.asset);
    const seen = new Map();
    for (const h of api) seen.set(h.key, (seen.get(h.key) ?? 0) + 1);
    return {
      total: taken.length,
      api: api.length,
      assets: taken.length - api.length,
      duplicates: [...seen.values()].reduce((n, c) => n + c - 1, 0),
    };
  };
}

async function load(page, route, ready, takeRequests) {
  const started = Date.now();
  await page.goto(route);
  await page.locator(ready).filter({ visible: true }).first().waitFor({ state: "visible", timeout: READY_TIMEOUT });
  const readyMs = Date.now() - started;
  await page.waitForTimeout(SETTLE_MS);
  const probe = await page.evaluate(() => window.__perf.take());
  const tbt = probe.longtasks.reduce((n, [, d]) => n + Math.max(0, d - 50), 0);
  return {
    readyMs,
    fcp: Math.round(probe.fcp),
    lcp: Math.round(probe.lcp),
    cls: Number(probe.cls.toFixed(3)),
    longTasks: probe.longtasks.length,
    tbt: Math.round(tbt),
    commits: probe.commits,
    rendered: probe.rendered,
    mounted: probe.mounted,
    top: probe.top.slice(0, 15),
    requests: takeRequests(),
  };
}

async function measure(browser, page, seed, renders, shotPath) {
  resetBudget();
  const context = await newContext(browser, page, renders);
  const takeRequests = meter(context);
  const tab = await context.newPage();
  const errors = [];
  tab.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  const route = page.route(seed);
  const out = { page: page.key, route };
  try {
    out.cold = await load(tab, route, page.ready, takeRequests);
    if (!renders) {
      await tab.goto("about:blank");
      takeRequests();
      out.warm = await load(tab, route, page.ready, takeRequests);
    }
  } catch (e) {
    out.error = String(e).split("\n")[0].slice(0, 300);
    out.errorUrl = tab.url();
    if (shotPath) await tab.screenshot({ path: shotPath }).catch(() => undefined);
  }
  out.pageErrors = errors.slice(0, 5);
  await context.close();
  return out;
}

async function main() {
  const outDir = process.argv[2];
  if (!outDir) throw new Error("usage: node tools/perf/ready-run.mjs <out-dir>");
  const seed = JSON.parse(readFileSync(path.join(outDir, "seed.json"), "utf8"));
  const { pages, skipped } = selectPages(seed, process.env.PERF_PAGES);
  for (const s of skipped) console.log(`[perf-ready] skipped ${s}`);
  // No fake camera or microphone: the meeting page is measured before joining, as a link opens it.
  const browser = await chromium.launch({ ...chromeOptions() });
  mkdirSync(path.join(outDir, "ready"), { recursive: true });
  try {
    for (let run = 1; run <= RUNS; run++) {
      for (const page of pages) {
        const r = await measure(browser, page, seed, false, path.join(outDir, "ready", `${page.key}-${run}-error.png`));
        writeFileSync(path.join(outDir, "ready", `${page.key}-${run}.json`), JSON.stringify({ ...r, run }, null, 1));
        console.log(
          `[perf-ready] ${page.key} #${run}: ${r.error ? `ERROR ${r.error}` : `cold ${r.cold.readyMs} ms, warm ${r.warm.readyMs} ms, ${r.cold.requests.api} API requests`}`,
        );
      }
    }
    if (process.env.PERF_RENDERS !== "0") {
      mkdirSync(path.join(outDir, "renders"), { recursive: true });
      for (const page of pages) {
        const r = await measure(browser, page, seed, true);
        writeFileSync(path.join(outDir, "renders", `${page.key}.json`), JSON.stringify(r, null, 1));
        console.log(`[perf-ready] renders ${page.key}: ${r.error ? `ERROR ${r.error}` : `${r.cold.commits} commits, ${r.cold.rendered} renders`}`);
      }
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
