// Spike only. Part 1: one person in a book-sized document, in the real app on the local stack.
//
//   PASS=timing|profile|renders node spike/docs-book-scale/single.mjs [pages...]
//
// timing:  cold + warm open milestones, typing latency at start/middle/end, scroll, outline jump,
//          replace-all, select all + copy, paste a chapter, undo/redo, save requests, version history.
// profile: the same open and typing with a CDP CPU profile per step (self time by package/file).
// renders: typing with the React render counter on (component renders per key).
import { API, BOOK_DIR, PAGE_HELPERS, chromium, copyBook, dav, docsUrl, newUserContext, pct, sleep, token, writeJson } from "./lib.mjs";
import { startProfile, stopProfile } from "./cpu.mjs";
import { bookMarkdown } from "./seed/book-md.mjs";

const PASS = process.env.PASS ?? "timing";
const SIZES = process.argv.slice(2).map(Number).filter(Boolean);
const sizes = SIZES.length ? SIZES : [100, 250, 500, 1000];
const KEYS = Number(process.env.SPIKE_KEYS ?? 40);
const TEXT = " the quick brown fox jumps over the lazy dog".repeat(4).slice(0, KEYS);

// In-page instruments: load milestones, per-key latency (keydown timestamp -> after the next
// paint), frame gaps, and the page count pagination shows.
const INSTRUMENTS = () => {
  const M = (window.__m = { text: 0, editor: 0, editable: 0, pages: 0, pagesAt: 0, keys: [], frames: null });
  const poll = setInterval(() => {
    const now = performance.now();
    if (!M.text && document.querySelector(".ProseMirror p, [role='textbox'] p, .markdown-view p")) M.text = now;
    if (!M.editor && document.querySelector(".ProseMirror")) M.editor = now;
    if (!M.editable && document.querySelector(".ProseMirror[contenteditable='true']")) M.editable = now;
    const n = document.querySelector("[data-rm-pagination]")?.children.length ?? 0;
    if (n !== M.pages) { M.pages = n; M.pagesAt = now; }
  }, 50);
  window.__stopPoll = () => clearInterval(poll);
  addEventListener("keydown", (e) => {
    const t0 = e.timeStamp;
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => M.keys.push(performance.now() - t0);
      ch.port2.postMessage(0);
    });
  }, true);
  window.__frames = {
    start() { M.frames = []; let last = performance.now(); const loop = (t) => { if (!M.frames) return; M.frames.push(t - last); last = t; requestAnimationFrame(loop); }; requestAnimationFrame(loop); },
    stop() { const f = M.frames ?? []; M.frames = null; return f; },
  };
  /** ms from now until after the next paint. */
  window.__nextPaint = () => new Promise((r) => { const t0 = performance.now(); requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(performance.now() - t0); ch.port2.postMessage(0); }); });
};

const take = (page) => page.evaluate(() => window.__spike.take());
const longSummary = (lt) => ({ longTasks: lt.length, longTaskMs: Math.round(lt.reduce((s, [, d]) => s + d, 0)), maxLongTaskMs: Math.round(Math.max(0, ...lt.map(([, d]) => d))) });

async function heapMb(cdp) {
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  return +(usedSize / 1048576).toFixed(1);
}

async function waitPagesSettled(page, timeoutMs = 600_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const m = await page.evaluate(() => ({ pages: window.__m.pages, at: window.__m.pagesAt, editable: window.__m.editable, now: performance.now() }));
    // With paper "None" there are no pages: settled 3 s after editable.
    if ((m.pages > 0 || process.env.SPIKE_PAPER === "none") && m.now - Math.max(m.at, m.editable) > 3000) return m;
    await sleep(500);
  }
  return null;
}

/** Watches collab saves (PUT files/collaboration) and the sidecar read on open. */
function watchCollab(page) {
  const saves = [];
  const reads = [];
  page.on("requestfinished", async (req) => {
    if (!req.url().includes("/files/collaboration")) return;
    const timing = req.timing();
    if (req.method() === "PUT") {
      const body = req.postDataBuffer() ?? Buffer.alloc(0);
      let header = null;
      try { const n = body.readUInt16BE(0); header = JSON.parse(body.subarray(2, 2 + n).toString()); } catch {}
      const res = await req.response();
      saves.push({ at: Date.now(), bytes: body.byteLength, documentLen: header?.documentLen, yjsLen: header?.yjsLen, status: res?.status(), ms: Math.round(timing.responseEnd) });
    } else if (req.method() === "GET") {
      const res = await req.response();
      let bytes = 0;
      try { bytes = (await res.body()).byteLength; } catch {}
      reads.push({ at: Date.now(), bytes, status: res?.status(), ms: Math.round(timing.responseEnd), url: req.url().split("?")[1]?.slice(0, 80) });
    }
  });
  return { saves, reads };
}

async function open(browser, apiPath, { context, profile } = {}) {
  const ctx = context ?? (await newUserContext(browser, "admin", { renders: PASS === "renders" }));
  if (!context) { await ctx.addInitScript(INSTRUMENTS); await ctx.addInitScript(PAGE_HELPERS); }
  const page = await ctx.newPage();
  page.setDefaultTimeout(600_000);
  const cdp = await ctx.newCDPSession(page);
  const collab = watchCollab(page);
  if (profile) await startProfile(cdp);
  const t0 = Date.now();
  await page.goto(docsUrl(apiPath));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 1_800_000 });
  const settled = await waitPagesSettled(page);
  const m = await page.evaluate(() => ({ ...window.__m, nav: performance.getEntriesByType("navigation")[0]?.startTime ?? 0 }));
  const cpu = profile ? await stopProfile(cdp) : null;
  const t = await take(page);
  return {
    ctx, page, cdp, collab,
    load: {
      textMs: Math.round(m.text), editorMs: Math.round(m.editor), editableMs: Math.round(m.editable),
      pagesDoneMs: Math.round(m.pagesAt), pages: settled?.pages ?? m.pages, wallMs: Date.now() - t0,
      fcp: Math.round(t.fcp), lcp: Math.round(t.lcp), ...longSummary(t.longtasks),
      sidecarReads: collab.reads.map(({ bytes, status, ms }) => ({ bytes, status, ms })),
      ...(cpu ? { cpu } : {}),
    },
  };
}

/** Puts the caret at a fraction of the document (0 = start of the first paragraph, 1 = end). */
async function caretAt(page, frac) {
  await page.evaluate((frac) => {
    const ed = window.__book.editor();
    const paras = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent.length > 40) paras.push(pos + node.nodeSize - 1);
      return node.type.name !== "paragraph";
    });
    const pos = paras[Math.min(paras.length - 1, Math.floor(frac * paras.length))];
    ed.chain().focus().setTextSelection(pos).scrollIntoView().run();
  }, frac);
  await sleep(1500);
}

async function typeBurst(page, cdp, label, { profile } = {}) {
  await take(page);
  await page.evaluate(() => { window.__m.keys = []; });
  if (profile) await startProfile(cdp);
  for (const ch of TEXT) await page.keyboard.type(ch, { delay: 0 }).then(() => sleep(110));
  await sleep(600);
  const cpu = profile ? await stopProfile(cdp, 30) : null;
  const keys = await page.evaluate(() => window.__m.keys.splice(0));
  const t = await take(page);
  const ev = t.events.filter((e) => e[2] === "keydown" || e[2] === "keypress" || e[2] === "keyup");
  return {
    where: label, keys: keys.length, p50: pct(keys, 50), p75: pct(keys, 75), p95: pct(keys, 95), max: pct(keys, 100),
    eventTimingOver16: ev.length, ...longSummary(t.longtasks),
    ...(PASS === "renders" ? { rendersPerKey: Math.round(t.rendered / Math.max(1, keys.length)), commitsPerKey: +(t.commits / Math.max(1, keys.length)).toFixed(1), topRendered: t.top.slice(0, 15) } : {}),
    ...(cpu ? { cpu } : {}),
  };
}

async function timed(page, fn) {
  await take(page);
  const t0 = Date.now();
  const extra = await fn();
  const paint = await page.evaluate(() => window.__nextPaint());
  const t = await take(page);
  return { ms: Date.now() - t0, afterPaintMs: Math.round(paint), ...longSummary(t.longtasks), ...(extra ?? {}) };
}

const SCROLLER = () => {
  let el = document.querySelector(".ProseMirror");
  while (el && !(/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 10)) el = el.parentElement;
  return el ?? document.scrollingElement;
};

async function scrollAll(page) {
  await page.evaluate(() => window.__book.editor().commands.setTextSelection(1));
  const box = await page.locator(".ProseMirror").first().boundingBox();
  await page.mouse.move(box.x + 200, 400);
  await take(page);
  await page.evaluate(() => window.__frames.start());
  const t0 = Date.now();
  for (let i = 0; i < 80; i++) { await page.mouse.wheel(0, 1600); await sleep(40); }
  const frames = await page.evaluate(() => window.__frames.stop());
  const moved = await page.evaluate(`(${SCROLLER})().scrollTop`);
  const t = await take(page);
  const jump = await timed(page, () => page.evaluate(`(() => { const el = (${SCROLLER})(); el.scrollTop = el.scrollHeight; return { scrollHeight: el.scrollHeight }; })()`));
  return {
    wheel80: { scrolledPx: Math.round(moved), ms: Date.now() - t0, frames: frames.length, p50FrameMs: pct(frames, 50), p95FrameMs: pct(frames, 95), framesOver50ms: frames.filter((f) => f > 50).length, ...longSummary(t.longtasks) },
    jumpToEnd: jump,
  };
}

async function outlineJump(page) {
  const items = page.getByRole("region", { name: "Outline" }).getByRole("button");
  const n = await items.count();
  if (!n) return { skipped: "no outline" };
  return timed(page, async () => { await items.nth(n - 1).click(); await sleep(50); });
}

/** Docs has no find/replace; this is what one would cost: search the doc, then one replace-all transaction. */
async function replaceAll(page) {
  const search = await page.evaluate(() => {
    const ed = window.__book.editor();
    const t0 = performance.now();
    const hits = [];
    ed.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      const re = /\blantern\b/g;
      let m;
      while ((m = re.exec(node.text))) hits.push(pos + m.index);
    });
    return { hits: hits.length, searchMs: Math.round(performance.now() - t0) };
  });
  const replace = await timed(page, () => page.evaluate(() => {
    const ed = window.__book.editor();
    const t0 = performance.now();
    const hits = [];
    ed.state.doc.descendants((node, pos) => {
      if (!node.isText) return;
      const re = /\blantern\b/g;
      let m;
      while ((m = re.exec(node.text))) hits.push(pos + m.index);
    });
    const tr = ed.state.tr;
    for (const pos of hits.reverse()) tr.insertText("lamp", pos, pos + 7);
    ed.view.dispatch(tr);
    return { dispatchMs: Math.round(performance.now() - t0) };
  }));
  return { ...search, replace };
}

async function selectAllCopy(page, context) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator(".ProseMirror").first().focus();
  const select = await timed(page, () => page.keyboard.press("Control+A"));
  const copy = await timed(page, () => page.keyboard.press("Control+C"));
  return { select, copy };
}

function chapterHtml(pages) {
  const { markdown } = bookMarkdown(pages, { seed: 777 });
  return markdown.split("\n\n").map((b) => b.startsWith("# ") ? `<h1>${b.slice(2)}</h1>` : b.startsWith("## ") ? `<h2>${b.slice(3)}</h2>` : b.startsWith("- ") ? `<ul>${b.split("\n").map((l) => `<li>${l.slice(2)}</li>`).join("")}</ul>` : `<p>${b.replace(/\*\*|\*|\[|\]\([^)]*\)/g, "")}</p>`).join("");
}

async function pasteChapter(page) {
  await caretAt(page, 0.5);
  const html = chapterHtml(20);
  return timed(page, () => page.evaluate((html) => {
    const dt = new DataTransfer();
    dt.setData("text/html", html);
    dt.setData("text/plain", "chapter");
    document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    return { htmlBytes: html.length };
  }, html));
}

async function undoRedo(page) {
  const undo = await timed(page, () => page.keyboard.press("Control+Z"));
  await sleep(1500);
  const redo = await timed(page, () => page.keyboard.press("Control+Shift+Z"));
  return { undo, redo };
}

async function editorSerialize(page) {
  return page.evaluate(() => {
    const ed = window.__book.editor();
    const md = ed.storage.markdown;
    const run = (fn) => { const t0 = performance.now(); const r = fn(); return [performance.now() - t0, r]; };
    const ser = [0, 1, 2].map(() => run(() => md.getMarkdown()));
    const text = ser[0][1];
    const parse = run(() => md.parser.parse(text));
    const json = run(() => JSON.stringify(ed.getJSON()).length);
    return {
      getMarkdownMs: ser.map(([t]) => Math.round(t)), markdownChars: text.length,
      markdownParseToHtmlMs: Math.round(parse[0]), getJsonMs: Math.round(json[0]), docNodes: ed.state.doc.content.size,
    };
  });
}

async function versionHistory(page) {
  const btn = page.getByRole("button", { name: "Version history" });
  if (!(await btn.count())) return { skipped: "no button" };
  const openT = await timed(page, async () => {
    await btn.click();
    await page.getByRole("dialog").or(page.locator("[class*='version-history']")).first().waitFor({ timeout: 120_000 });
    await sleep(500);
  });
  const rows = page.locator(".version-history-row__item");
  const count = await rows.count();
  let preview = null;
  let restore = null;
  if (count > 1) {
    preview = await timed(page, async () => { await rows.nth(1).click(); await sleep(1500); });
    const restoreBtn = page.getByRole("button", { name: /^Restore/ }).first();
    if (await restoreBtn.count()) {
      restore = await timed(page, async () => {
        await restoreBtn.click();
        const confirm = page.getByRole("button", { name: /^Restore/ }).last();
        await sleep(300);
        if (await confirm.isVisible().catch(() => false)) await confirm.click().catch(() => {});
        await sleep(3000);
      });
    }
  }
  await page.keyboard.press("Escape").catch(() => {});
  return { open: openT, versions: count, preview, restore };
}

async function serverMsFor(since) {
  // The request log the stack writes (stack/count-requests.php): match PUT files/collaboration.
  const fs = await import("node:fs");
  const file = process.env.WGW_SPIKE_REQLOG;
  if (!file || !fs.existsSync(file)) return null;
  return fs.readFileSync(file, "utf8").trim().split("\n").map((l) => l.split("\t"))
    .filter((f) => +f[0] * 1000 >= since && f[3] === "PUT" && f[4].endsWith("/files/collaboration"))
    .map((f) => +f[1]);
}

/** One step with a time limit; a step that does not finish is recorded as such. */
async function step(name, pages, fn, limitMs = Number(process.env.SPIKE_STEP_MS ?? 300_000)) {
  const t0 = Date.now();
  let timer;
  const r = await Promise.race([
    fn().catch((e) => ({ error: String(e).slice(0, 200) })),
    new Promise((res) => { timer = setTimeout(() => res({ timedOut: true, limitMs }), limitMs); }),
  ]);
  clearTimeout(timer);
  console.log(pages, name, Math.round((Date.now() - t0) / 1000) + "s", JSON.stringify(r).slice(0, 300));
  return r;
}

/** First open of a freshly uploaded book (Markdown only, no Yjs state yet): an author importing a manuscript. */
async function importOpen(browser, pages, profile) {
  const { markdown } = bookMarkdown(pages, { seed: 4242 });
  const apiPath = `${BOOK_DIR}/import-${pages}-${Date.now()}.md`;
  await dav("PUT", apiPath, markdown, "text/markdown; charset=utf-8");
  const ctx = await newUserContext(browser, "admin");
  await ctx.addInitScript(INSTRUMENTS);
  await ctx.addInitScript(PAGE_HELPERS);
  const page = await ctx.newPage();
  page.setDefaultTimeout(1_800_000);
  const cdp = await ctx.newCDPSession(page);
  const collab = watchCollab(page);
  if (profile) await startProfile(cdp);
  const t0 = Date.now();
  await page.goto(docsUrl(apiPath));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 1_800_000 });
  const settled = await waitPagesSettled(page, 1_800_000);
  const m = await page.evaluate(() => window.__m);
  const cpu = profile ? await stopProfile(cdp, 30) : null;
  const t = await take(page);
  const wallMs = Date.now() - t0;
  await sleep(8000);
  await ctx.close();
  await dav("DELETE", apiPath).catch(() => {});
  return { textMs: Math.round(m.text), editableMs: Math.round(m.editable), pagesDoneMs: Math.round(m.pagesAt), pages: settled?.pages ?? m.pages, wallMs, ...longSummary(t.longtasks), firstSaves: collab.saves.map(({ bytes, documentLen, yjsLen, status }) => ({ bytes, documentLen, yjsLen, status })), ...(cpu ? { cpu } : {}) };
}

async function runSize(browser, pages) {
  const out = { pages, pass: PASS, bodySync: process.env.SPIKE_BODY_SYNC !== "0", paper: process.env.SPIKE_PAPER ?? "default" };
  const profile = PASS === "profile";
  if (PASS !== "renders" && process.env.SPIKE_IMPORT !== "0") out.importOpen = await step("importOpen", pages, () => importOpen(browser, pages, profile), 1_800_000);
  // Cold: a fresh browser profile (no IndexedDB copy of the room).
  // Every run edits its own copy of the seeded book (stored Markdown + Yjs state).
  const apiPath = await copyBook(pages, `${PASS}${Date.now() % 1e6}`);
  out.copy = apiPath;
  const cold = await open(browser, apiPath, { profile });
  out.cold = cold.load;
  console.log(pages, "cold", JSON.stringify(out.cold).slice(0, 400));
  out.heapAfterOpenMb = await heapMb(cold.cdp);
  out.serialize = await step("serialize", pages, () => editorSerialize(cold.page));

  // Warm: same profile, the room is in IndexedDB now.
  await cold.page.close();
  const warm = await open(browser, apiPath, { context: cold.ctx, profile });
  out.warm = warm.load;
  console.log(pages, "warm", JSON.stringify(out.warm).slice(0, 400));
  const { page, cdp, collab } = warm;

  out.typing = [];
  const typingStart = Date.now();
  for (const [label, frac] of [["start", 0], ["middle", 0.5], ["end", 1]]) {
    await caretAt(page, frac);
    out.typing.push(await typeBurst(page, cdp, label, { profile }));
    console.log(pages, "type", label, JSON.stringify(out.typing.at(-1)).slice(0, 300));
  }
  await sleep(5000);
  const typingSaves = collab.saves.filter((s) => s.at >= typingStart);
  console.log(pages, "saves", collab.saves.length);
  out.savesWhileTyping = { durationS: Math.round((Date.now() - typingStart) / 1000), saves: typingSaves, serverMs: await serverMsFor(typingStart) };

  // SPIKE_ACTIONS=0 skips the actions below (for the 1,000-page book, where each takes minutes).
  if (PASS === "timing" && process.env.SPIKE_ACTIONS !== "0") {
    out.scroll = await step("scroll", pages, () => scrollAll(page));
    out.outlineJump = await step("outline", pages, () => outlineJump(page));
    out.replaceAll = await step("replaceAll", pages, () => replaceAll(page));
    await sleep(4000);
    out.selectAllCopy = await step("selectAllCopy", pages, () => selectAllCopy(page, warm.ctx));
    out.pasteChapter = await step("paste", pages, () => pasteChapter(page));
    await sleep(3000);
    out.undoRedo = await step("undoRedo", pages, () => undoRedo(page));
    await sleep(6000);
    out.heapAfterEditsMb = await heapMb(cdp);
    out.versionHistory = await step("versionHistory", pages, () => versionHistory(page));
    out.allSaves = collab.saves;
  }
  await warm.ctx.close();
  await dav("DELETE", apiPath).catch(() => {});
  return out;
}

async function main() {
  const browser = await chromium.launch();
  try {
    for (const pages of sizes) {
      const row = await runSize(browser, pages);
      writeJson(`single-${PASS}-${pages}${process.env.SPIKE_PAPER ? `-${process.env.SPIKE_PAPER}` : ""}.json`, row);
    }
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
