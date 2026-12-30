// Page breaks of a seed book with A4, after pages settle: for each top-level block, the page its
// top and its bottom are on, and the page count. Same copy recipe as the timing runs.
//   node breaks.mjs <pages> <out.json>     (WGW_SPIKE_APP picks the build)
import fs from "node:fs";
import { chromium, copyBook, docsUrl, newUserContext, sleep, dav } from "./lib.mjs";
const pages = Number(process.argv[2]);
const out = process.argv[3];
const browser = await chromium.launch();
const apiPath = await copyBook(pages, `breaks${Date.now() % 1e6}`);
const ctx = await newUserContext(browser, "admin", { viewport: { width: Number(process.env.VW ?? 1280), height: 900 } });
const page = await ctx.newPage();
const t0 = Date.now();
await page.goto(docsUrl(apiPath));
await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 600_000 });
let last = -1, stableSince = Date.now(), settledAt = 0;
while (Date.now() - t0 < 900_000) {
  const n = await page.evaluate(() => document.querySelector("[data-rm-pagination]")?.children.length ?? 0);
  if (n !== last) { last = n; stableSince = Date.now(); settledAt = Date.now() - t0; }
  if (n > 0 && Date.now() - stableSince > 6000) break;
  await sleep(200);
}
const result = await page.evaluate(() => {
  const dom = document.querySelector(".ProseMirror");
  const breakers = Array.from(dom.querySelectorAll("[data-rm-pagination] .breaker")).map((b) => b.getBoundingClientRect().bottom);
  const pageOf = (y) => { let lo = 0, hi = breakers.length; while (lo < hi) { const m = (lo + hi) >> 1; if (breakers[m] <= y + 0.5) lo = m + 1; else hi = m; } return lo; };
  const blocks = [];
  for (const el of dom.children) {
    if (el.matches("[data-rm-pagination], .rm-first-page-header")) continue;
    const r = el.getBoundingClientRect();
    blocks.push([pageOf(r.top), pageOf(r.bottom - 1)]);
  }
  return { pageCount: breakers.length, blocks };
});
fs.writeFileSync(out, JSON.stringify({ pages, settledMs: settledAt, ...result }));
console.log(pages, "pageCount", result.pageCount, "blocks", result.blocks.length, "settledMs", settledAt);
await ctx.close(); await browser.close(); await dav("DELETE", apiPath).catch(() => {});
