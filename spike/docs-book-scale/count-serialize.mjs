// Spike only: how many full-document Markdown serialisations one open and one keystroke cause.
// Wraps the serializer's serialize() in the page and counts calls whose input is the whole document.
//   node spike/docs-book-scale/count-serialize.mjs [pages=100]
import { PAGE_HELPERS, chromium, copyBook, dav, docsUrl, newUserContext, sleep, writeJson } from "./lib.mjs";

const PAGES = Number(process.argv[2] ?? 100);
const apiPath = await copyBook(PAGES, `count${Date.now() % 1e6}`);
const browser = await chromium.launch();
const ctx = await newUserContext(browser, "admin");
await ctx.addInitScript(PAGE_HELPERS);
const page = await ctx.newPage();
page.setDefaultTimeout(1_800_000);
await page.goto(docsUrl(apiPath));
await page.locator(".ProseMirror[contenteditable='true']").first().waitFor();
await page.evaluate(() => {
  window.__ser = { full: 0, partial: 0, editors: 0 };
  // Every editor (live and the temporary ones a save builds) shares the tiptap-markdown serializer class.
  const ed = window.__book.editor();
  const proto = Object.getPrototypeOf(ed.storage.markdown.serializer);
  const orig = proto.serialize;
  proto.serialize = function (content) {
    const big = (content?.nodeSize ?? content?.content?.size ?? 0) > 10_000;
    window.__ser[big ? "full" : "partial"]++;
    if (big) {
      // Caller chain by function name (the unminified build keeps names); skip library frames.
      const names = (new Error().stack ?? "").split("\n").slice(2).map((l) => l.trim().replace(/^at /, "").split(" ")[0]).filter((n) => n && !/^(serialize|getMarkdown|Object\.|Array\.|new|<anonymous>|https?:)/.test(n)).slice(0, 4).join(" < ");
      window.__ser.by ??= {};
      window.__ser.by[names] = (window.__ser.by[names] ?? 0) + 1;
    }
    return orig.call(this, content);
  };
});
await sleep(20_000);
const settle = await page.evaluate(() => ({ ...window.__ser }));
await page.evaluate(() => { window.__ser = { full: 0, partial: 0, by: {} }; const ed = window.__book.editor(); ed.chain().focus().setTextSelection(Math.floor(ed.state.doc.content.size / 2)).run(); });
await sleep(3000);
const select = await page.evaluate(() => ({ ...window.__ser }));
await page.evaluate(() => { window.__ser = { full: 0, partial: 0, by: {} }; });
const KEYS = 5;
for (let i = 0; i < KEYS; i++) { await page.keyboard.type("x"); await sleep(4000); }
const typing = await page.evaluate(() => ({ ...window.__ser }));
await page.evaluate(() => { window.__ser = { full: 0, partial: 0, by: {} }; });
await sleep(8000);
const afterSave = await page.evaluate(() => ({ ...window.__ser }));
const out = { pages: PAGES, idleAfterOpen20s: settle, caretMoveOnly: select, keys: KEYS, typing, perKey: +(typing.full / KEYS).toFixed(1), next8sIncludingSave: afterSave };
console.log(JSON.stringify(out));
writeJson(`count-serialize-${PAGES}.json`, out);
await browser.close();
await dav("DELETE", apiPath).catch(() => {});
