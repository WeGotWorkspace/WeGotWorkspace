// Spike only. Memory after 10 minutes of editing, one person, per book size.
//   node spike/docs-book-scale/soak.mjs [pages...]       env SPIKE_SOAK_S (600)
// Types at a steady pace (a word, Enter now and then), moves to another chapter every 60 s,
// and samples the JS heap after a forced GC every 60 s. Also counts saves and their bytes.
import { PAGE_HELPERS, chromium, copyBook, dav, docsUrl, newUserContext, sleep, writeJson } from "./lib.mjs";

const SOAK_S = Number(process.env.SPIKE_SOAK_S ?? 600);
const SIZES = process.argv.slice(2).map(Number).filter(Boolean);

async function heap(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const nodes = metrics.find((m) => m.name === "Nodes")?.value ?? 0;
  return { heapMb: +(usedSize / 1048576).toFixed(1), domNodes: nodes };
}

async function run(browser, pages) {
  const ctx = await newUserContext(browser, "admin");
  await ctx.addInitScript(PAGE_HELPERS);
  const page = await ctx.newPage();
  page.setDefaultTimeout(900_000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  await cdp.send("Performance.enable");
  const saves = [];
  page.on("requestfinished", (req) => {
    if (req.method() === "PUT" && req.url().includes("/files/collaboration")) saves.push({ at: Date.now(), bytes: (req.postDataBuffer() ?? Buffer.alloc(0)).byteLength });
  });
  const apiPath = await copyBook(pages, `soak${Date.now() % 1e6}`);
  await page.goto(docsUrl(apiPath));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 900_000 });
  await sleep(10_000);
  const samples = [{ s: 0, ...(await heap(cdp)) }];
  const t0 = Date.now();
  let keys = 0;
  let minute = 0;
  while (Date.now() - t0 < SOAK_S * 1000) {
    const m = Math.floor((Date.now() - t0) / 60_000);
    if (m !== minute || keys === 0) {
      if (m !== minute) samples.push({ s: m * 60, keys, saves: saves.length, ...(await heap(cdp)) });
      minute = m;
      await page.evaluate((frac) => {
        const ed = window.__book.editor();
        const paras = [];
        ed.state.doc.descendants((n, pos) => { if (n.type.name === "paragraph" && n.textContent.length > 40) paras.push(pos + n.nodeSize - 1); return n.type.name !== "paragraph"; });
        ed.chain().focus().setTextSelection(paras[Math.floor(frac * paras.length)]).scrollIntoView().run();
      }, (m * 0.37) % 1);
    }
    const word = keys % 50 === 49 ? "\n" : " words";
    for (const ch of word) { await page.keyboard.type(ch === "\n" ? "" : ch); if (ch === "\n") await page.keyboard.press("Enter"); keys++; await sleep(150); }
  }
  await sleep(8000);
  samples.push({ s: SOAK_S, keys, saves: saves.length, ...(await heap(cdp)) });
  await ctx.close();
  await dav("DELETE", apiPath).catch(() => {});
  const bytes = saves.reduce((s, x) => s + x.bytes, 0);
  return { pages, soakS: SOAK_S, keys, saves: saves.length, savedMb: +(bytes / 1048576).toFixed(1), samples };
}

const browser = await chromium.launch();
try {
  for (const pages of SIZES.length ? SIZES : [100, 250, 500, 1000]) {
    const r = await run(browser, pages);
    console.log(JSON.stringify(r));
    writeJson(`soak-${pages}.json`, r);
  }
} finally {
  await browser.close();
}
