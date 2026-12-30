// Pagination spike bench: open a seeded book (A4), wait for pages to settle, then type keys
// mid-book with the CPU slowed down. Reports open milestones, key latency, and where the
// typing time went (Performance.getMetrics: script / style / layout; CPU profile by source).
//   node pag.mjs <pages> <label>      env: RATE=4 KEYS=20 WHERE=0.5 PROFILE=1
import fs from "node:fs";
import { PAGE_HELPERS, chromium, copyBook, dav, docsUrl, newUserContext, pct, sleep } from "./lib.mjs";
import { startProfile, stopProfile } from "./cpu.mjs";

const pages = Number(process.argv[2]);
const label = process.argv[3] ?? "run";
const RATE = Number(process.env.RATE ?? 4);
const KEYS = Number(process.env.KEYS ?? 20);
const WHERE = Number(process.env.WHERE ?? 0.5);
const OUT = process.env.SPIKE_OUT ?? "./results";
const TEXT = " the quick brown fox jumps over the lazy dog".repeat(4).slice(0, KEYS);

const INSTRUMENTS = () => {
  const M = (window.__m = { editable: 0, pages: 0, pagesAt: 0, keys: [] });
  setInterval(() => {
    const now = performance.now();
    if (!M.editable && document.querySelector(".ProseMirror[contenteditable='true']")) M.editable = now;
    const n = document.querySelector("[data-rm-pagination]")?.children.length ?? window.__spikePages?.() ?? 0;
    if (n !== M.pages) { M.pages = n; M.pagesAt = now; }
  }, 50);
  addEventListener("keydown", (e) => {
    const t0 = e.timeStamp;
    requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => M.keys.push(performance.now() - t0); ch.port2.postMessage(0); });
  }, true);
};

const metrics = async (cdp) => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));

const browser = await chromium.launch();
const apiPath = await copyBook(pages, `pag${Date.now() % 1e6}`);
const ctx = await newUserContext(browser, "admin");
await ctx.addInitScript(INSTRUMENTS);
await ctx.addInitScript(PAGE_HELPERS);
if (process.env.CV) await ctx.addInitScript(() => { const add = () => { const st = document.createElement("style"); st.textContent = ".ProseMirror > * { content-visibility: auto; contain-intrinsic-size: auto 120px; }"; document.head.appendChild(st); }; if (document.head) add(); else document.addEventListener("DOMContentLoaded", add); });
const page = await ctx.newPage();
page.setDefaultTimeout(900_000);
const cdp = await ctx.newCDPSession(page);
await cdp.send("Performance.enable");
if (process.env.OPEN_RATE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.OPEN_RATE) });
if (process.env.OPEN_PROFILE) await startProfile(cdp);
const before0 = await metrics(cdp);
const t0 = Date.now();
await page.goto(docsUrl(apiPath));
await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 900_000 });
let settled = null;
while (Date.now() - t0 < 900_000) {
  const m = await page.evaluate(() => ({ ...window.__m, now: performance.now() }));
  if ((m.pages > 0 || process.env.SPIKE_PAPER === "none") && m.now - Math.max(m.pagesAt, m.editable) > 4000) { settled = m; break; }
  await sleep(300);
}
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
const after0 = await metrics(cdp);
const openCost = { task: Math.round((after0.TaskDuration - before0.TaskDuration) * 1000), script: Math.round((after0.ScriptDuration - before0.ScriptDuration) * 1000), style: Math.round((after0.RecalcStyleDuration - before0.RecalcStyleDuration) * 1000), layout: Math.round((after0.LayoutDuration - before0.LayoutDuration) * 1000), layouts: after0.LayoutCount - before0.LayoutCount };
if (process.env.OPEN_PROFILE) { await stopProfile(cdp, 5); }
console.log(label, pages, "openCost", JSON.stringify(openCost));
if (process.env.OPEN_ONLY) { console.log(label, pages, "open", JSON.stringify({ editableMs: Math.round(settled.editable), pagesDoneMs: Math.round(Math.max(settled.pagesAt, settled.editable)), pages: settled.pages })); await ctx.close(); await browser.close(); await dav("DELETE", apiPath).catch(() => {}); process.exit(0); }
const open = { editableMs: Math.round(settled.editable), pagesDoneMs: Math.round(Math.max(settled.pagesAt, settled.editable)), pages: settled.pages };
console.log(label, pages, "open", JSON.stringify(open));

// Caret in the middle of a long paragraph at WHERE of the book.
await page.evaluate((frac) => {
  const ed = window.__book.editor();
  const paras = [];
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent.length > 200) paras.push(pos + 1 + Math.floor(node.content.size / 2));
    return node.type.name !== "paragraph";
  });
  ed.chain().focus().setTextSelection(paras[Math.min(paras.length - 1, Math.floor(frac * paras.length))]).scrollIntoView().run();
}, WHERE);
await sleep(2500);

let live = null;
if (process.env.LIVE) {
  for (const f of ["page-flow.iife.js", "live-page.js"]) await page.addScriptTag({ content: fs.readFileSync(new URL("./" + f, import.meta.url), "utf8") });
  live = await page.evaluate(() => window.__live.start({ firstBandTop: 1026.92, period: 1148.97, bandHeight: 218.09 }));
  console.log(label, pages, "live start", JSON.stringify(live));
}
const bursts = [];
for (const rate of [1, RATE]) {
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await page.evaluate(() => { window.__m.keys = []; });
  const profile = process.env.PROFILE === "1" && rate === RATE;
  if (profile) await startProfile(cdp);
  const before = await metrics(cdp);
  for (const ch of TEXT) { await page.keyboard.type(ch, { delay: 0 }); await sleep(110); }
  await sleep(700 * rate);
  const after = await metrics(cdp);
  const cpu = profile ? await stopProfile(cdp, 30) : null;
  const k = await page.evaluate(() => window.__m.keys.splice(0));
  const flowStats = live ? await page.evaluate(() => window.__live.take()) : null;
  const d = (n) => +((after[n] - before[n]) * 1000 / k.length).toFixed(1);
  const row = {
    rate, n: k.length, p50: pct(k, 50), p95: pct(k, 95), max: pct(k, 100),
    perKeyMs: { task: d("TaskDuration"), script: d("ScriptDuration"), style: d("RecalcStyleDuration"), layout: d("LayoutDuration") },
    perKey: { layouts: +((after.LayoutCount - before.LayoutCount) / k.length).toFixed(1), styles: +((after.RecalcStyleCount - before.RecalcStyleCount) / k.length).toFixed(1) },
    ...(flowStats ? { flow: flowStats } : {}),
    ...(cpu ? { cpu } : {}),
  };
  bursts.push(row);
  console.log(label, pages, "type", JSON.stringify({ ...row, cpu: undefined }));
}
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/${label}-${pages}.json`, JSON.stringify({ label, pages, open, live, bursts }, null, 1));
await ctx.close(); await browser.close(); await dav("DELETE", apiPath).catch(() => {});
