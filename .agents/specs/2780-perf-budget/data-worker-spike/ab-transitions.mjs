#!/usr/bin/env node
/**
 * Spike follow-up (#2780): cold Contacts with data updates as transitions vs as they are today.
 * Same build both sides; `on` sets localStorage `wgw.spike.transitions` = "1"
 * (useHybridBootstrap then lands every data update after the first paint in startTransition).
 *
 * Per run: fresh context, token sign-in, CPU throttle Nx, open /contacts/all, wait for the
 * first contact (ready), then at once, while the first download and its passes still run, a
 * scripted loop: type in search, clear it, open contacts, switch list, scroll.
 * Latency = Event Timing duration (input until the next paint), max per interaction.
 * TBT and long tasks: Long Tasks API, navigation until WINDOW_MS.
 * Usage: node ab-transitions.mjs <outDir> <off|on> <rate> <round>   [PROBE=1: print selector counts only]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const { chromium } = createRequire(path.join(repo, "packages/apps/package.json"))("playwright");
const [outDir, mode, rateArg = "4", round = "1"] = process.argv.slice(2);
const RATE = Number(rateArg);
const BASE = process.env.BASE ?? "http://127.0.0.1:4192";
const API = process.env.API ?? "http://127.0.0.1:9083";
const WINDOW_MS = Number(process.env.WINDOW_MS ?? 25_000);
mkdirSync(outDir, { recursive: true });
const power = () => execSync("pmset -g batt").toString().match(/(\d+)%; (\w+)/)?.slice(1).join(" ");

const PROBE = `(() => {
  const P = (window.__ab = { longtasks: [], events: [], frames: [], recordFrames: false, tag: "load" });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longtasks.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) P.events.push({ id: e.interactionId, t: e.startTime, d: e.duration, tag: P.tag }); }).observe({ type: "event", durationThreshold: 16, buffered: true });
  let last = 0;
  const tick = (t) => { if (P.recordFrames && last) P.frames.push(t - last); last = t; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();`;

async function signIn() {
  const res = await fetch(`${API}/api/v1/auth/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "storybook-dev" }) });
  if (!res.ok) throw new Error(`sign-in ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  return { token: (await res.json()).access_token, refresh: cookie?.split(";")[0].slice("wgw_refresh=".length) ?? null };
}

const powerStart = power();
const browser = await chromium.launch({ channel: "chromium" });
const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1400, height: 900 } });
const { token, refresh } = await signIn();
if (refresh) await context.addCookies([{ name: "wgw_refresh", value: refresh, domain: new URL(BASE).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
await context.addInitScript(([t, on]) => {
  localStorage.setItem("wgw.api.access_token", t);
  localStorage.setItem("wgw.api.session_kind", "member");
  if (on) localStorage.setItem("wgw.spike.transitions", "1");
}, [token, mode === "on"]);
await context.addInitScript(PROBE);
const tab = await context.newPage();
const errors = [];
tab.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await tab.goto("/favicon.ico").catch(() => undefined);
const cdp = await context.newCDPSession(tab);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: RATE });
const t0 = Date.now();
await tab.goto("/contacts/all");
await tab.getByRole("heading", { name: /^Anna Adams$/ }).first().waitFor({ state: "visible", timeout: 120_000 });
const readyMs = Date.now() - t0;

const search = tab.getByRole("searchbox").or(tab.getByPlaceholder(/search/i)).first();
const rows = tab.locator("button[data-list-item-id]");
// Sidebar entries: the "All contacts" button's siblings (address books, groups).
const lists = tab.locator("aside button, nav button").filter({ hasText: /^(All contacts|Personal|Team)$/ });
if (process.env.PROBE) {
  console.log({ search: await search.count(), rows: await rows.count(), lists: await lists.count(), listNames: await lists.allInnerTexts().then((a) => a.slice(0, 8)) });
  await browser.close();
  process.exit(0);
}
const tag = (t) => tab.evaluate((x) => (window.__ab.tag = x), t);
const loops = [];
while (Date.now() - t0 < WINDOW_MS - 7000 && loops.length < 3) {
  const l0 = Date.now();
  await tag("search");
  await search.click({ timeout: 5000 });
  for (const ch of "smith") { await tab.keyboard.type(ch); await tab.waitForTimeout(120); }
  await tab.waitForTimeout(400);
  for (let i = 0; i < 5; i++) { await tab.keyboard.press("Backspace"); await tab.waitForTimeout(80); }
  await tab.waitForTimeout(400);
  await tag("open");
  for (let i = 0; i < 4; i++) { await rows.nth(1 + i * 2).click({ timeout: 5000 }).catch(() => undefined); await tab.waitForTimeout(350); }
  await tag("switch");
  const n = Math.min(3, await lists.count());
  for (let i = n - 1; i >= 0; i--) { await lists.nth(i).click({ timeout: 5000 }).catch(() => undefined); await tab.waitForTimeout(400); }
  await tag("scroll");
  const box = await rows.first().boundingBox().catch(() => null);
  if (box) {
    await tab.mouse.move(box.x + box.width / 2, box.y + 40);
    await tab.evaluate(() => (window.__ab.recordFrames = true));
    for (let i = 0; i < 15; i++) { await tab.mouse.wheel(0, 400); await tab.waitForTimeout(40); }
    for (let i = 0; i < 15; i++) { await tab.mouse.wheel(0, -400); await tab.waitForTimeout(40); }
    await tab.evaluate(() => (window.__ab.recordFrames = false));
  }
  loops.push(Date.now() - l0);
}
const rest = WINDOW_MS - (Date.now() - t0);
if (rest > 0) await tab.waitForTimeout(rest);
const probe = await tab.evaluate(() => window.__ab);
await browser.close();

const per = new Map();
for (const e of probe.events) { const k = e.id; const c = per.get(k); if (!c || e.d > c.d) per.set(k, { tag: e.tag, d: e.d }); }
const byTag = {};
for (const { tag: t, d } of per.values()) (byTag[t] ??= []).push(d);
const lt = probe.longtasks.filter(([s]) => s < WINDOW_MS);
const out = {
  mode, rate: RATE, round: Number(round), power: { start: powerStart, end: power() }, readyMs,
  tbt: Math.round(lt.reduce((n, [, d]) => n + Math.max(0, d - 50), 0)), longTasks: lt.length, longTaskMs: Math.round(lt.reduce((n, [, d]) => n + d, 0)),
  interactions: byTag, frames: probe.frames.map((f) => Math.round(f)), loops, errors: errors.slice(0, 10),
};
writeFileSync(path.join(outDir, `ab-${mode}-${RATE}x-r${round}.json`), JSON.stringify(out));
const q = (a, p) => { if (!a?.length) return "-"; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
const all = Object.entries(byTag).filter(([t]) => t !== "load").flatMap(([, v]) => v);
console.log(`[${out.power.start}] ${mode} ${RATE}x r${round}: ready ${readyMs} TBT ${out.tbt} long ${out.longTasks}/${out.longTaskMs}ms; n=${all.length} p50 ${q(all, 0.5)} p95 ${q(all, 0.95)}; ${Object.entries(byTag).map(([t, v]) => `${t} ${v.length}:${q(v, 0.5)}/${q(v, 0.95)}`).join(" ")}; frames>50 ${out.frames.filter((f) => f > 50).length}/${out.frames.length}; loops ${loops.length}; err ${errors.length}`);
