// Spike only: what one remote edit costs a person who is only watching. Two people in one copy of
// a book; A types KEYS characters in one paragraph, B does nothing. On B: main-thread busy time
// (CDP TaskDuration), remote transactions applied, and whole-document Markdown serialisations.
// Isolates the per-edit cost from CPU contention between many browsers on one machine.
//   SPIKE_BODY_SYNC=0 node spike/docs-book-scale/remote-cost.mjs [pages=100] [keys=20]
import { PAGE_HELPERS, chromium, copyBook, dav, docsUrl, newUserContext, sleep, writeJson } from "./lib.mjs";

const PAGES = Number(process.argv[2] ?? 100);
const KEYS = Number(process.argv[3] ?? 20);
const DOC = await copyBook(PAGES, `remote${Date.now() % 1e6}`);
const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] });
const open = async (user) => {
  const ctx = await newUserContext(browser, user);
  await ctx.addInitScript(PAGE_HELPERS);
  const page = await ctx.newPage();
  page.setDefaultTimeout(1_800_000);
  await page.goto(docsUrl(DOC));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  return { page, cdp };
};
const busy = async (p) => (await p.cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration").value;
const a = await open("spike01");
const b = await open("spike02");
await sleep(30_000); // first save, comment re-anchoring, presence settle
await b.page.evaluate(() => {
  const ed = window.__book.editor();
  window.__r = { remoteTx: 0, serialize: 0 };
  ed.on("transaction", ({ transaction: tr }) => { if (tr.docChanged && tr.getMeta("y-sync$")?.isChangeOrigin) window.__r.remoteTx++; });
  const proto = Object.getPrototypeOf(ed.storage.markdown.serializer);
  const orig = proto.serialize;
  proto.serialize = function (c) { if ((c?.nodeSize ?? 0) > 10_000) window.__r.serialize++; return orig.call(this, c); };
});
await a.page.evaluate(() => { const ed = window.__book.editor(); ed.chain().focus().setTextSelection(Math.floor(ed.state.doc.content.size / 3)).run(); });
await sleep(2000);
const b0 = await busy(b), a0 = await busy(a), t0 = Date.now();
for (let i = 0; i < KEYS; i++) { await a.page.keyboard.type(i % 5 === 4 ? " " : "w"); await sleep(300); }
const typedMs = Date.now() - t0;
await sleep(Math.max(15_000, typedMs)); // let B catch up and any save finish
const wall = (Date.now() - t0) / 1000;
const b1 = await busy(b), a1 = await busy(a);
const r = await b.page.evaluate(() => window.__r);
const out = {
  pages: PAGES, keysTypedByA: KEYS, typedMs, windowS: +wall.toFixed(1),
  watcher: { busyS: +(b1 - b0).toFixed(1), remoteTransactions: r.remoteTx, wholeDocSerialisations: r.serialize, busyMsPerRemoteTransaction: r.remoteTx ? Math.round(((b1 - b0) * 1000) / r.remoteTx) : null, busyMsPerKeyOfA: Math.round(((b1 - b0) * 1000) / KEYS) },
  typist: { busyS: +(a1 - a0).toFixed(1), busyMsPerKey: Math.round(((a1 - a0) * 1000) / KEYS) },
};
console.log(JSON.stringify(out));
writeJson(`remote-cost-${PAGES}.json`, out);
await browser.close();
await dav("DELETE", DOC).catch(() => {});
