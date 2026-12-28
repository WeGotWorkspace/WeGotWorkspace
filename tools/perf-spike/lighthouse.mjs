#!/usr/bin/env node
// Perf spike: Lighthouse (navigation mode) on each main view, signed in.
// Usage: node tools/perf-spike/lighthouse.mjs <lighthouse-module-dir> <outDir> [desktop|mobile]
// Signs in through the API, puts the token where the app reads it, then runs Lighthouse
// on the same Chrome without clearing storage. Each route runs on a cold profile.
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [lhDir, outDir, preset = "desktop"] = process.argv.slice(2);
const require = createRequire(path.join(lhDir, "package.json"));
const { default: lighthouse } = await import(require.resolve("lighthouse"));
const pw = await import(createRequire(import.meta.url).resolve("@playwright/test"));
const chromium = pw.chromium ?? pw.default.chromium;
const BASE = process.env.SPIKE_BASE ?? "http://127.0.0.1:4173";
const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const ROUTES = {
  home: "/",
  calendar: "/calendar",
  contacts: "/contacts/all",
  notes: "/notes/all",
  tasks: "/tasks",
  drive: "/drive?view=folder&path=My%20Drive%2FSpike%20Big%20Folder",
  "docs-home": "/docs",
  "docs-long": `/docs?file=${encodeURIComponent("users/admin/Spike Docs/Spike long 30k words.md")}`,
  "sheets-home": "/sheets",
  "sheets-big": `/sheets?file=${encodeURIComponent("users/admin/Spike Sheets/Spike big 5000x20.ycsv")}`,
  "meet-channel": `/meet/channels/${process.env.SPIKE_CHANNEL ?? "chat-spike-general-yceeyz"}`,
  settings: "/settings",
};
mkdirSync(outDir, { recursive: true });
const summary = {};
let port = 9300;
const only = process.env.SPIKE_LH_ONLY?.split(",");
for (const [name, route] of Object.entries(ROUTES)) {
  if (only && !only.includes(name)) continue;
  port += 1;
  const res = await fetch(`${API}/api/v1/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "storybook-dev" }),
  });
  const { access_token: token } = await res.json();
  const refresh = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  const profileDir = mkdtempSync(path.join(tmpdir(), "spike-lh-"));
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: process.env.SPIKE_CHROME ?? "/opt/pw-browsers/chromium",
    args: [`--remote-debugging-port=${port}`],
  });
  if (refresh) {
    await context.addCookies([{ name: "wgw_refresh", value: refresh.split(";")[0].slice("wgw_refresh=".length), domain: new URL(BASE).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
  }
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.evaluate((t) => {
    localStorage.setItem("wgw.api.access_token", t);
    localStorage.setItem("wgw.api.session_kind", "member");
  }, token);
  await page.goto("about:blank");
  const flags = {
    port,
    output: "json",
    logLevel: "error",
    onlyCategories: ["performance"],
    disableStorageReset: true,
  };
  const config =
    preset === "desktop"
      ? (await import(require.resolve("lighthouse/core/config/desktop-config.js"))).default
      : undefined;
  try {
    const result = await lighthouse(`${BASE}${route}`, flags, config);
    const lhr = result.lhr;
    const a = lhr.audits;
    summary[name] = {
      score: Math.round((lhr.categories.performance.score ?? 0) * 100),
      fcp: Math.round(a["first-contentful-paint"].numericValue),
      lcp: Math.round(a["largest-contentful-paint"].numericValue),
      tbt: Math.round(a["total-blocking-time"].numericValue),
      si: Math.round(a["speed-index"].numericValue),
      cls: Number((a["cumulative-layout-shift"].numericValue ?? 0).toFixed(3)),
      tti: Math.round(a.interactive?.numericValue ?? 0),
      requests: a["network-requests"]?.details?.items?.length ?? null,
      transferKiB: Math.round((a["total-byte-weight"]?.numericValue ?? 0) / 1024),
      unusedJsKiB: Math.round((a["unused-javascript"]?.details?.overallSavingsBytes ?? 0) / 1024),
      mainThreadMs: Math.round(a["mainthread-work-breakdown"]?.numericValue ?? 0),
      bootupMs: Math.round(a["bootup-time"]?.numericValue ?? 0),
      domSize: a["dom-size"]?.numericValue ?? null,
      finalUrl: lhr.finalDisplayedUrl?.replace(BASE, ""),
    };
    console.log(name, JSON.stringify(summary[name]));
  } catch (e) {
    summary[name] = { error: String(e).slice(0, 200) };
    console.log(name, "ERROR", String(e).slice(0, 200));
  }
  await context.close();
}
writeFileSync(path.join(outDir, `lighthouse-${preset}${only ? "-" + only.join("+") : ""}.json`), JSON.stringify(summary, null, 2));
