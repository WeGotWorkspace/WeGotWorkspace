// node sim.mjs <pages> <out.json>: open a seed book (A4), wait for pages to settle, run sim-page.js.
import fs from "node:fs";
import { chromium, copyBook, docsUrl, newUserContext, sleep, dav } from "./lib.mjs";
const pages = Number(process.argv[2]);
const out = process.argv[3];
const browser = await chromium.launch();
const apiPath = await copyBook(pages, `sim${Date.now() % 1e6}`);
const ctx = await newUserContext(browser, "admin", { viewport: { width: Number(process.env.VW ?? 1280), height: 900 } });
const page = await ctx.newPage();
const t0 = Date.now();
await page.goto(docsUrl(apiPath));
await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 600_000 });
let last = -1, stableSince = Date.now();
while (Date.now() - t0 < 900_000) {
  const n = await page.evaluate(() => document.querySelector("[data-rm-pagination]")?.children.length ?? 0);
  if (n !== last) { last = n; stableSince = Date.now(); }
  if (n > 0 && Date.now() - stableSince > 6000) break;
  await sleep(200);
}
await page.addScriptTag({ content: fs.readFileSync(new URL("./sim-page.js", import.meta.url), "utf8") });
if (process.env.RATE) { const cdp = await ctx.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.RATE) }); }
const r = await page.evaluate((o) => window.__sim(o), { render: !!process.env.RENDER, quantize: !!process.env.QUANT });
const { ref, sim, ...summary } = r;
fs.writeFileSync(out, JSON.stringify({ ...summary, ref, sim }));
console.log(pages, JSON.stringify(summary, null, 1).slice(0, 4000));
await ctx.close(); await browser.close(); await dav("DELETE", apiPath).catch(() => {});
