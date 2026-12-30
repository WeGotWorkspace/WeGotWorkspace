// Docs page engine bench (#3308): open time and key-to-screen latency, library against engine.
// For each book × paper × engine: open the book with the CPU slowed down (OPEN_RATE), wait
// until the page count has settled, then type KEYS keys mid-book at each typing rate.
//   node tools/perf/page-engine/bench.mjs [sizes...]
//   env: PAPERS=a4,none ENGINES=library,engine OPEN_RATE=4 RATES=1,4,6 KEYS=20 WHERE=0.5
// Local dev stack only (see README.md). Results go to results/bench-*.json.
import { PAGE_READERS, SIZES, bookPath, chromium, copyDoc, dav, docsUrl, newUserContext, pct, sleep, writeJson } from "./lib.mjs";

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
const SIZES_RUN = sizes.length ? sizes : SIZES;
const list = (name, fallback) => (process.env[name] ?? fallback).split(",").filter(Boolean);
const PAPERS = list("PAPERS", "a4,none");
const ENGINES = list("ENGINES", "library,engine");
const OPEN_RATE = Number(process.env.OPEN_RATE ?? 4);
const RATES = list("RATES", "1,4,6").map(Number);
const KEYS = Number(process.env.KEYS ?? 20);
const WHERE = Number(process.env.WHERE ?? 0.5);
const QUIET_MS = Number(process.env.QUIET_MS ?? 4000);
const TEXT = " the quick brown fox jumps over the lazy dog".repeat(4).slice(0, KEYS);

/** Open milestones and key latency: keydown to the first frame after it has painted. */
const INSTRUMENTS = () => {
  const M = (window.__m = { editable: 0, pages: 0, pagesAt: 0, keys: [] });
  setInterval(() => {
    const now = performance.now();
    if (!M.editable && document.querySelector(".ProseMirror[contenteditable='true']")) M.editable = now;
    const n = window.__pages?.count() ?? 0;
    if (n !== M.pages) {
      M.pages = n;
      M.pagesAt = now;
    }
  }, 50);
  addEventListener(
    "keydown",
    (e) => {
      const t0 = e.timeStamp;
      requestAnimationFrame(() => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => M.keys.push(performance.now() - t0);
        ch.port2.postMessage(0);
      });
    },
    true,
  );
};

const metrics = async (cdp) => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));

async function run(browser, size, paper, engine) {
  const apiPath = await copyDoc(bookPath(size), `bench${Date.now() % 1e6}`);
  const ctx = await newUserContext(browser, "admin", { engine, paper });
  await ctx.addInitScript(PAGE_READERS);
  await ctx.addInitScript(INSTRUMENTS);
  const page = await ctx.newPage();
  page.setDefaultTimeout(900_000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  try {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: OPEN_RATE });
    const t0 = Date.now();
    await page.goto(docsUrl(apiPath));
    await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 900_000 });
    let settled = null;
    while (Date.now() - t0 < 900_000) {
      const m = await page.evaluate(() => ({ ...window.__m, now: performance.now() }));
      const pagesReady = paper === "none" || m.pages > 0;
      if (pagesReady && m.now - Math.max(m.pagesAt, m.editable) > QUIET_MS * OPEN_RATE) {
        settled = m;
        break;
      }
      await sleep(300);
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    if (!settled) throw new Error("did not settle");
    const open = {
      rate: OPEN_RATE,
      editableMs: Math.round(settled.editable),
      pagesDoneMs: Math.round(Math.max(settled.pagesAt, settled.editable)),
      pages: settled.pages,
      // Pages that hold a block, as compare.mjs counts them.
      contentPages:
        paper === "none" ? 0 : await page.evaluate(() => Math.max(0, ...window.__pages.blocks().blocks.map((b) => b[1])) + 1),
    };

    // Caret in the middle of a long paragraph at WHERE of the book.
    await page.evaluate((frac) => {
      const ed = window.__pages.editor();
      const paras = [];
      ed.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.textContent.length > 200) paras.push(pos + 1 + Math.floor(node.content.size / 2));
        return node.type.name !== "paragraph";
      });
      ed.chain().focus().setTextSelection(paras[Math.min(paras.length - 1, Math.floor(frac * paras.length))]).scrollIntoView().run();
    }, WHERE);
    await sleep(2500);

    const typing = [];
    for (const rate of RATES) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await page.evaluate(() => {
        window.__m.keys = [];
      });
      const before = await metrics(cdp);
      for (const ch of TEXT) {
        await page.keyboard.type(ch, { delay: 0 });
        await sleep(110);
      }
      await sleep(700 * rate);
      const after = await metrics(cdp);
      const keys = await page.evaluate(() => window.__m.keys.splice(0));
      const engineStats = await page.evaluate(() => window.__pages.engineStats());
      const per = (n) => +(((after[n] - before[n]) * 1000) / keys.length).toFixed(1);
      typing.push({
        rate,
        n: keys.length,
        p50: pct(keys, 50),
        p95: pct(keys, 95),
        max: pct(keys, 100),
        perKeyMs: { task: per("TaskDuration"), script: per("ScriptDuration"), style: per("RecalcStyleDuration"), layout: per("LayoutDuration") },
        ...(engineStats ? { lastEngineStep: engineStats } : {}),
      });
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    return { size, paper, engine, open, typing };
  } finally {
    await ctx.close();
    await dav("DELETE", apiPath).catch(() => {});
  }
}

const rows = [];
const browser = await chromium.launch();
try {
  for (const size of SIZES_RUN) {
    for (const paper of PAPERS) {
      for (const engine of ENGINES) {
        const row = await run(browser, size, paper, engine);
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    }
  }
} finally {
  await browser.close();
}
writeJson(`bench-${SIZES_RUN.join("-")}-${PAPERS.join("-")}.json`, rows);

const cell = (r, rate) => {
  const t = r.typing.find((x) => x.rate === rate);
  return t ? `${t.p50} / ${t.p95}` : "–";
};
console.log(`\n| Book | Paper | Engine | Pages | Editable at ${OPEN_RATE}x (ms) | Pages done at ${OPEN_RATE}x (ms) | ${RATES.map((r) => `Key p50 / p95 at ${r}x (ms)`).join(" | ")} |`);
console.log(`|---|---|---|---|---|---|${RATES.map(() => "---|").join("")}`);
for (const r of rows) {
  console.log(`| ${r.size} | ${r.paper} | ${r.engine} | ${r.paper === "none" ? "–" : r.open.contentPages} | ${r.open.editableMs} | ${r.paper === "none" ? "–" : r.open.pagesDoneMs} | ${RATES.map((rate) => cell(r, rate)).join(" | ")} |`);
}
