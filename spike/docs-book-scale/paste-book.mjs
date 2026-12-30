// Spike only (#3308 follow-up): paste a whole book in one go into an empty document, then undo it.
// Measures time until the paste is on screen, until the main thread is quiet again, the longest task,
// heap after GC, whether the editor still takes keys, and what the saves after paste and after undo
// return (status and size).
//
//   SPIKE_PAPER=a4|none node spike/docs-book-scale/paste-book.mjs [pages=1000]
//
// The clipboard holds the book as HTML (markdown-it render of the seed Markdown) plus plain text,
// as a copy from another editor or a browser page would.
import { createRequire } from "node:module";
import path from "node:path";
import { BOOK_DIR, PAGE_HELPERS, chromium, dav, docsUrl, newUserContext, pct, sleep, writeJson } from "./lib.mjs";
import { startProfile, stopProfile } from "./cpu.mjs";
import { bookMarkdown } from "./seed/book-md.mjs";

const require = createRequire(import.meta.url);
const markdownit = require(path.resolve(import.meta.dirname, "../../node_modules/.pnpm/markdown-it@14.3.4/node_modules/markdown-it"));

const PAGES = Number(process.argv[2] ?? 1000);
const PAPER = process.env.SPIKE_PAPER ?? "default";
const PROFILE = process.env.SPIKE_PROFILE === "1";
const QUIET_MS = 5000;

const INSTR = () => {
  const L = (window.__lt = []);
  new PerformanceObserver((list) => { for (const e of list.getEntries()) L.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true });
  window.__nextPaint = () => new Promise((r) => { const t0 = performance.now(); requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(performance.now() - t0); ch.port2.postMessage(0); }); });
  window.__keys = [];
  addEventListener("keydown", (e) => { const t0 = e.timeStamp; requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => window.__keys.push(performance.now() - t0); ch.port2.postMessage(0); }); }, true);
};

const heapMb = async (cdp) => {
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  return +(usedSize / 1048576).toFixed(1);
};

/** Waits until no long task has started or ended for QUIET_MS; returns the long tasks since `since`. */
async function untilQuiet(page, since, limitMs = 3_600_000) {
  const t0 = Date.now();
  for (;;) {
    const s = await page.evaluate(({ since, quiet }) => {
      const lt = window.__lt.filter(([st]) => st >= since);
      const lastEnd = Math.max(since, ...lt.map(([st, d]) => st + d));
      return { now: performance.now(), lastEnd, n: lt.length, total: lt.reduce((a, [, d]) => a + d, 0), max: Math.max(0, ...lt.map(([, d]) => d)), quiet: performance.now() - lastEnd > quiet };
    }, { since, quiet: QUIET_MS });
    if (s.quiet || Date.now() - t0 > limitMs) {
      return { quietAfterMs: Math.round(s.lastEnd - since), longTasks: s.n, longTaskMs: Math.round(s.total), maxLongTaskMs: Math.round(s.max), timedOut: !s.quiet };
    }
    await sleep(1000);
  }
}

async function typeProbe(page) {
  await page.evaluate(() => { window.__keys = []; });
  for (const ch of "probe") { await page.keyboard.type(ch); await sleep(150); }
  await sleep(2000);
  const keys = await page.evaluate(() => window.__keys);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
  return { keys: keys.length, p50: pct(keys, 50), max: pct(keys, 100) };
}

const { markdown } = bookMarkdown(PAGES, { seed: 4242 });
const html = markdownit().render(markdown);
const docPath = `${BOOK_DIR}/paste-${PAPER}-${PAGES}-${Date.now() % 1e6}.md`;
await dav("PUT", docPath, Buffer.from("# Pasted book\n\nStart here.\n"), "text/markdown; charset=utf-8");

const browser = await chromium.launch();
const ctx = await newUserContext(browser, "admin");
await ctx.addInitScript(PAGE_HELPERS);
await ctx.addInitScript(INSTR);
const page = await ctx.newPage();
page.setDefaultTimeout(3_600_000);
const cdp = await ctx.newCDPSession(page);
const saves = [];
const watch = (req, failed) => {
  if (req.method() !== "PUT" || !req.url().includes("/files/collaboration")) return;
  const body = req.postDataBuffer() ?? Buffer.alloc(0);
  let header = null;
  try { const n = body.readUInt16BE(0); header = JSON.parse(body.subarray(2, 2 + n).toString()); } catch {}
  req.response().then((res) => saves.push({ at: Date.now(), bytes: body.byteLength, markdownBytes: header?.documentLen, yjsBytes: header?.yjsLen, status: failed ? "failed" : res?.status() })).catch(() => saves.push({ at: Date.now(), bytes: body.byteLength, status: "failed" }));
};
page.on("requestfinished", (r) => watch(r, false));
page.on("requestfailed", (r) => watch(r, true));

await page.goto(docsUrl(docPath));
await page.locator(".ProseMirror[contenteditable='true']").first().waitFor();
await sleep(5000);
const out = { pages: PAGES, paper: PAPER, htmlBytes: html.length, markdownBytes: Buffer.byteLength(markdown), heapBeforeMb: await heapMb(cdp) };
await page.evaluate(() => { const ed = window.__book.editor(); ed.chain().focus().setTextSelection(ed.state.doc.content.size - 1).run(); });
await sleep(1000);

// Paste.
if (PROFILE) await startProfile(cdp);
const pasteAt = await page.evaluate(() => performance.now());
const t0 = Date.now();
await page.evaluate((html) => {
  const dt = new DataTransfer();
  dt.setData("text/html", html);
  dt.setData("text/plain", html.replace(/<[^>]+>/g, ""));
  document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
}, html);
out.pasteHandlerMs = Date.now() - t0;
out.pasteUntilPaintMs = Math.round(out.pasteHandlerMs + (await page.evaluate(() => window.__nextPaint())));
out.paste = await untilQuiet(page, pasteAt);
if (PROFILE) out.pasteCpu = await stopProfile(cdp, 30);
out.docSizeAfterPaste = await page.evaluate(() => window.__book.editor().state.doc.content.size);
out.pagesAfterPaste = await page.evaluate(() => document.querySelector("[data-rm-pagination]")?.children.length ?? 0);
out.editableAfterPaste = await page.evaluate(() => document.querySelector(".ProseMirror")?.getAttribute("contenteditable") === "true");
out.heapAfterPasteMb = await heapMb(cdp);
out.keysAfterPaste = await typeProbe(page);
await untilQuiet(page, await page.evaluate(() => performance.now()));
await sleep(20_000); // let the save run
out.savesAfterPaste = saves.splice(0).map(({ at, ...s }) => ({ ...s, sAfterPaste: Math.round((at - t0) / 1000) }));

// Undo the paste (the probe keys were typed and deleted after it, so undo until the size is back).
// Each press is timed on its own: to the next paint, then until the main thread is quiet.
const t1 = Date.now();
out.undoPresses = [];
for (let i = 0; i < 6; i++) {
  const at = await page.evaluate(() => performance.now());
  const p0 = Date.now();
  await page.keyboard.press("Control+z");
  const toPaintMs = Math.round(Date.now() - p0 + (await page.evaluate(() => window.__nextPaint())));
  const q = await untilQuiet(page, at, 1_800_000);
  const size = await page.evaluate(() => window.__book.editor().state.doc.content.size);
  out.undoPresses.push({ toPaintMs, ...q, docSize: size });
  if (size < 1000) break;
}
out.undo = out.undoPresses.at(-1);
out.docSizeAfterUndo = await page.evaluate(() => window.__book.editor().state.doc.content.size);
out.heapAfterUndoMb = await heapMb(cdp);
out.keysAfterUndo = await typeProbe(page);
// A real edit that stays in the document, then a minute for the save to go out (or not).
await page.keyboard.type(" kept after undo");
await sleep(60_000);
out.savesAfterUndoWaitS = Math.round((Date.now() - t1) / 1000);
out.docStatusText = await page.evaluate(() => [...document.querySelectorAll("[role=status], [aria-live]")].map((e) => e.textContent.trim()).filter(Boolean).slice(0, 5));
out.savesAfterUndo = saves.splice(0).map(({ at, ...s }) => ({ ...s, sAfterUndo: Math.round((at - t1) / 1000) }));

console.log(JSON.stringify(out, (k, v) => (k === "pasteCpu" ? { busyMs: v.busyMs, bySource: v.bySource.slice(0, 8), byFunction: v.byFunction.slice(0, 8) } : v)));
writeJson(`paste-${PAGES}-${PAPER}.json`, out);
await browser.close();
await dav("DELETE", docPath).catch(() => {});
