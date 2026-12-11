#!/usr/bin/env node
// Lighthouse baseline runner (mobile, default simulated throttling) for the perf budget.
// Each run: fresh Chrome profile → sign in through the login form (except the login page) →
// drop the service worker, Cache Storage and HTTP cache → Lighthouse navigation with
// disableStorageReset, so the session stays and every byte loads cold.
// Usage: node lh-run.mjs <origin> <outDir> <runs> [pageKey,...]
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import puppeteer from "puppeteer-core";
import lighthouse from "lighthouse";

const origin = process.argv[2] ?? "http://127.0.0.1:4872";
const outDir = process.argv[3] ?? "lh-out";
const runs = Number(process.argv[4] ?? 3);
const only = process.argv[5]?.split(",");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHANNEL = process.env.CHANNEL ?? "chat-grp-6b62bbc013250b6a48fa4cc213a73422965a95ab";
const MEETING = process.env.MEETING ?? "kbjx-smsb-wm6l";

export const PAGES = {
  login: "/login",
  home: "/overview",
  contacts: "/contacts/all",
  calendar: "/calendar/week/2026-12-10",
  drive: "/drive",
  docs: `/docs?file=${encodeURIComponent("users/admin/Quarterly plan.md")}`,
  sheets: `/sheets?file=${encodeURIComponent("users/admin/Sales 2026.ycsv")}`,
  chat: `/meet/channels/${CHANNEL}`,
  meet: `/meet/meetings/${MEETING}`,
};

async function signIn(page) {
  await page.goto(`${origin}/login`, { waitUntil: "networkidle2" });
  await page.type('input[type="text"]', "admin");
  await page.type('input[type="password"]', "storybook-dev");
  await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 60_000 }), page.click('button[type="submit"]')]);
  await new Promise((r) => setTimeout(r, 3000));
  await page.evaluate(async () => {
    for (const r of (await navigator.serviceWorker?.getRegistrations?.()) ?? []) await r.unregister();
    for (const k of (await caches?.keys?.()) ?? []) await caches.delete(k);
  });
  await page.goto("about:blank");
  const cdp = await page.createCDPSession();
  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
}

function summarize(lhr) {
  const a = lhr.audits;
  const reqs = a["network-requests"]?.details?.items ?? [];
  const scripts = reqs.filter((r) => r.resourceType === "Script");
  const isEntry = (u) => /\/assets\/(index|theme-boot)[-.][^/]*\.js/.test(u);
  const sumBy = (list, k) => list.reduce((s, r) => s + (r[k] ?? 0), 0);
  const boot = a["bootup-time"]?.details?.items ?? [];
  const mt = a["mainthread-work-breakdown"]?.details?.items ?? [];
  const mtBy = Object.fromEntries(mt.map((i) => [i.group, i.duration]));
  return {
    score: Math.round((lhr.categories.performance.score ?? 0) * 100),
    fcp: a["first-contentful-paint"].numericValue,
    lcp: a["largest-contentful-paint"].numericValue,
    tbt: a["total-blocking-time"].numericValue,
    cls: a["cumulative-layout-shift"].numericValue,
    si: a["speed-index"].numericValue,
    tti: a["interactive"]?.numericValue ?? null,
    jsShellTransfer: sumBy(scripts.filter((r) => isEntry(r.url)), "transferSize"),
    jsShellParsed: sumBy(scripts.filter((r) => isEntry(r.url)), "resourceSize"),
    jsTotalTransfer: sumBy(scripts, "transferSize"),
    jsTotalParsed: sumBy(scripts, "resourceSize"),
    jsRequests: scripts.length,
    totalTransfer: sumBy(reqs, "transferSize"),
    requests: reqs.length,
    scriptingMs: mtBy.scriptEvaluation ?? 0,
    parseCompileMs: mtBy.scriptParseCompile ?? 0,
    styleLayoutMs: mtBy.styleLayout ?? 0,
    mainThreadMs: mt.reduce((s, i) => s + i.duration, 0),
    bootupMs: a["bootup-time"]?.numericValue ?? null,
    unusedJsBytes: a["unused-javascript"]?.details?.overallSavingsBytes ?? null,
    domSize: a["dom-size"]?.numericValue ?? null,
    lcpElement: a["largest-contentful-paint-element"]?.details?.items?.[0]?.items?.[0]?.node?.snippet ?? null,
    finalUrl: lhr.finalDisplayedUrl,
    warnings: lhr.runWarnings,
    topBoot: boot.slice(0, 5).map((b) => ({ url: b.url.replace(origin, ""), total: Math.round(b.total), scripting: Math.round(b.scripting), parse: Math.round(b.scriptParseCompile) })),
  };
}

const LOAD_MAX = Number(process.env.LOAD_MAX ?? 0);
async function waitForQuietHost() {
  if (!LOAD_MAX) return;
  const end = Date.now() + 15 * 60_000;
  while (os.loadavg()[0] > LOAD_MAX && Date.now() < end) await new Promise((r) => setTimeout(r, 10_000));
}

async function one(key, run) {
  await waitForQuietHost();
  const loadBefore = os.loadavg()[0];
  const profile = mkdtempSync(path.join(os.tmpdir(), "wgw-lh-"));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=412,823"],
    defaultViewport: null,
  });
  try {
    const page = await browser.newPage();
    if (key !== "login") await signIn(page);
    const url = `${origin}${PAGES[key]}`;
    const result = await lighthouse(
      url,
      { output: "json", logLevel: "error", onlyCategories: ["performance"], disableStorageReset: key !== "login", ...(process.env.THROTTLING ? { throttlingMethod: process.env.THROTTLING } : {}) },
      undefined,
      page,
    );
    const lhr = result.lhr;
    writeFileSync(path.join(outDir, `${key}-${run}.json`), JSON.stringify(lhr));
    const s = { ...summarize(lhr), loadBefore, loadAfter: os.loadavg()[0] };
    writeFileSync(path.join(outDir, `${key}-${run}.summary.json`), JSON.stringify(s, null, 1));
    console.log(`${key} #${run}: score ${s.score} lcp ${Math.round(s.lcp)} tbt ${Math.round(s.tbt)} cls ${s.cls.toFixed(3)} load ${loadBefore.toFixed(1)} js ${Math.round(s.jsTotalTransfer / 1024)}K → ${s.finalUrl.replace(origin, "")}`);
  } finally {
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

mkdirSync(outDir, { recursive: true });
const keys = only ?? Object.keys(PAGES);
// Interleave pages per round so slow drift on the host spreads over every page.
for (let run = 1; run <= runs; run++) {
  for (const key of keys) {
    try {
      await one(key, run);
    } catch (e) {
      console.log(`${key} #${run}: FAILED ${e.message}`);
    }
  }
}
