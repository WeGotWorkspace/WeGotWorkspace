// node shapes.mjs <out.json>: a document of break shapes the seed books lack, run through sim-page.js.
import fs from "node:fs";
import { chromium, copyBook, docsUrl, newUserContext, sleep, dav } from "./lib.mjs";
const out = process.argv[2];
const browser = await chromium.launch();
const apiPath = await copyBook(100, `shapes${Date.now() % 1e6}`);
const ctx = await newUserContext(browser, "admin", { viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
await page.goto(docsUrl(apiPath));
await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 600_000 });
await sleep(3000);
const words = (n, s = 1) => Array.from({ length: n }, (_, i) => ["harbour", "lantern", "winter", "quiet", "silver", "reason"][(i * 7 + s) % 6]).join(" ");
const para = (n, s) => `<p>${words(n, s)}</p>`;
let html = "";
for (let rep = 0; rep < 6; rep++) {
  html += `<h2>Shapes ${rep}</h2>` + para(400, rep) + para(300, rep + 1);
  html += `<ul>${Array.from({ length: 40 }, (_, i) => `<li><p>${words(12 + (i % 5) * 9, i)}</p></li>`).join("")}</ul>`;
  html += `<ol>${Array.from({ length: 15 }, (_, i) => `<li><p>${words(30, i)}</p><ul><li><p>${words(20, i + 1)}</p></li></ul></li>`).join("")}</ol>`;
  html += `<blockquote>${Array.from({ length: 12 }, (_, i) => para(60, i)).join("")}</blockquote>`;
  html += `<pre><code>${Array.from({ length: 90 }, (_, i) => `line ${i} ${words(6, i)}`).join("\n")}</code></pre>`;
  html += Array.from({ length: 25 }, () => "<p></p>").join("") + para(80, rep);
  html += `<table><tbody>${Array.from({ length: 70 }, (_, i) => `<tr><td><p>${words(4 + (i % 3) * 10, i)}</p></td><td><p>${words(8, i + 2)}</p></td><td><p>${i}</p></td></tr>`).join("")}</tbody></table>`;
  html += `<table><tbody><tr><td><p>${words(1600, rep)}</p></td><td><p>tall row</p></td></tr></tbody></table>`;
  html += para(120, rep) + `<div data-type="page-break"></div>` + para(50, rep) + `<div data-type="page-break"></div><div data-type="page-break"></div>` + para(40, rep);
  html += `<h3>After breaks ${rep}</h3>` + para(200, rep + 2);
}
const info = await page.evaluate((h) => { const ed = document.querySelector(".ProseMirror").editor; ed.commands.setContent(h); const types = {}; ed.state.doc.forEach((n) => { types[n.type.name] = (types[n.type.name] ?? 0) + 1; }); return types; }, html);
console.log("top-level types", JSON.stringify(info));
const t0 = Date.now();
let last = -1, stableSince = Date.now();
while (Date.now() - t0 < 300_000) {
  const n = await page.evaluate(() => document.querySelector("[data-rm-pagination]")?.children.length ?? 0);
  if (n !== last) { last = n; stableSince = Date.now(); }
  if (n > 0 && Date.now() - stableSince > 6000) break;
  await sleep(200);
}
await page.addScriptTag({ content: fs.readFileSync(new URL("./sim-page.js", import.meta.url), "utf8") });
const r = await page.evaluate(() => window.__sim({ render: true }));
const { ref, sim, ...summary } = r;
const tags = await page.evaluate(() => Array.from(document.querySelector(".ProseMirror").children).filter((el) => !el.matches("[data-rm-pagination], .rm-first-page-header, .spike-spacer")).map((el) => el.tagName + (el.dataset.type ? ":" + el.dataset.type : "")));
const byTag = {};
tags.forEach((t, i) => { const b = (byTag[t] ??= { n: 0, split: 0, dataDiff: 0 }); b.n++; if (ref[i][0] !== ref[i][1]) b.split++; if (ref[i][0] !== sim[i][0] || ref[i][1] !== sim[i][1]) b.dataDiff++; });
fs.writeFileSync(out, JSON.stringify({ ...summary, byTag, tags, ref, sim }));
console.log(JSON.stringify({ pages: [summary.refPageCount, summary.simPageCount], dataDiff: summary.diff, renderDiff: summary.render?.diff, stats: summary.stats, byTag }, null, 1));
console.log("first data diffs", JSON.stringify(summary.firstDiffs.slice(0, 8)));
console.log("first render diffs", JSON.stringify(summary.render?.firstDiffs?.slice(0, 5)));
await ctx.close(); await browser.close(); await dav("DELETE", apiPath).catch(() => {});
