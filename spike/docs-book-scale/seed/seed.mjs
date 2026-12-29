// Spike only: seeds the book documents into the local dev stack the way production holds them.
//   1. Four figures uploaded into the Team drive (WebDAV PUT), their FileNode ids read over JMAP.
//   2. Each book's Markdown PUT into `/groups/team/Book Spike/book-<pages>.md` (as a person's upload).
//   3. Each book opened once in the real app as admin. The editor builds the Y.Doc from the Markdown,
//      comment threads are added through the editor's own command and comments map (one per ~5 pages),
//      and the editor's save writes Markdown + Yjs sidecar through `PUT files/collaboration`.
//
//   node spike/docs-book-scale/seed/seed.mjs [pages...]     (default: 100 250 500 1000)
import zlib from "node:zlib";
import { bookMarkdown } from "./book-md.mjs";
import { API, BOOK_DIR, PAGE_HELPERS, bookPath, chromium, dav, docsUrl, jmap, newUserContext, sleep, token, writeJson } from "../lib.mjs";

const SIZES = process.argv.slice(2).map(Number).filter(Boolean);
const sizes = SIZES.length ? SIZES : [100, 250, 500, 1000];

function png(w, h, [r, g, b]) {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set([(r + x) & 255, g, (b + (x >> 2)) & 255], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => { let c = ~0; for (const x of buf) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (t, d) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function seedFigures() {
  await dav("MKCOL", BOOK_DIR);
  await dav("MKCOL", `${BOOK_DIR}/figures`);
  const colors = [[70, 120, 180], [180, 90, 60], [60, 150, 90], [140, 140, 40]];
  for (let i = 0; i < 4; i++) await dav("PUT", `${BOOK_DIR}/figures/fig-${i + 1}.png`, png(800, 450, colors[i]), "image/png");
  const { access } = await token("admin");
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const out = await jmap(access, [["FileNode/query", { accountId: "admin", filter: { name: `fig-${i + 1}.png` } }, "q"]]);
    ids.push(`drive:${out[0][1].ids.at(-1)}`);
  }
  return ids;
}

/** Comment threads the way Docs stores them: one per ~5 pages, created in the threads API, then marked in the text. */
async function planComments(page, count) {
  return page.evaluate((count) => {
    const ed = window.__book.editor();
    const paras = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent.length > 120) paras.push(pos);
      return node.type.name !== "paragraph";
    });
    const step = Math.max(1, Math.floor(paras.length / count));
    const out = [];
    for (let i = 0; i < paras.length && out.length < count; i += step) {
      const from = paras[i] + 1 + 10;
      const to = from + 24;
      // A ULID (Crockford base32): fixed prefix, the counter in the random part.
      const id = `01JBQT${String(window.__bookPages ?? 0).padStart(4, "0")}${String(out.length).padStart(16, "0")}`;
      out.push({ id, anchorText: ed.state.doc.textBetween(from, to), anchorFrom: from, anchorTo: to });
    }
    return out;
  }, count);
}

async function createThreads(apiPath, threads) {
  const { access } = await token("admin");
  for (const t of threads) {
    const res = await fetch(`${API}/api/v1/files/threads?path=${encodeURIComponent(apiPath)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...t, kind: "comment", body: "Check this date against the archive." }),
    });
    if (!res.ok) throw new Error(`thread ${t.id}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}

/** One transaction for all marks (one per transaction costs seconds each at 250+ pages), mirrored into the comments map. */
async function markComments(page, threads) {
  return page.evaluate((threads) => {
    const ed = window.__book.editor();
    const ydoc = window.__book.ydoc();
    const tr = ed.state.tr;
    const markType = ed.state.schema.marks.comment;
    for (const t of threads) tr.addMark(t.anchorFrom, t.anchorTo, markType.create({ id: t.id }));
    ed.view.dispatch(tr);
    const at = new Date(Date.UTC(2026, 11, 1, 9, 0, 0)).toISOString();
    ydoc.transact(() => {
      for (const t of threads) {
        ydoc.getMap("comments").set(t.id, {
          anchorText: t.anchorText, anchorFrom: t.anchorFrom, anchorTo: t.anchorTo, createdAt: at,
          createdBy: { id: "admin", name: "Admin" }, resolved: false,
          messages: [{ id: `${t.id.slice(0, 25)}M`, body: "Check this date against the archive.", createdAt: at, author: { id: "admin", name: "Admin" } }],
        });
      }
    });
    let marks = 0;
    ed.state.doc.descendants((n) => { if (n.marks?.some((m) => m.type.name === "comment")) marks++; });
    return marks;
  }, threads);
}

async function main() {
  const figures = await seedFigures();
  const browser = await chromium.launch();
  const recipe = { figures, books: [] };
  try {
    for (const pages of sizes) {
      const { markdown, words, chapters, figures: figN, links } = bookMarkdown(pages, { figures });
      await dav("PUT", bookPath(pages), markdown, "text/markdown; charset=utf-8");
      const context = await newUserContext(browser, "admin");
      await context.addInitScript(PAGE_HELPERS);
      const page = await context.newPage();
      page.setDefaultTimeout(2_400_000);
      const t0 = Date.now();
      await page.goto(docsUrl(bookPath(pages)));
      await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 2_400_000 });
      const openMs = Date.now() - t0;
      await page.evaluate((p) => { window.__bookPages = p; }, pages);
      const threads = await planComments(page, Math.round(pages / 5));
      await createThreads(bookPath(pages), threads);
      // Reopen so the editor lists the threads before their marks land (else it strips them).
      // The editor marks threads from their anchors by itself and saves; markComments then only fills gaps.
      const saved = page.waitForResponse((r) => r.url().includes("/files/collaboration") && r.request().method() === "PUT" && r.ok(), { timeout: 2_400_000 });
      await page.reload();
      await page.locator(".ProseMirror[contenteditable='true']").first().waitFor({ timeout: 2_400_000 });
      await sleep(5000);
      const markedNodes = await markComments(page, threads);
      const added = threads.length;
      const res = await saved;
      const req = res.request();
      // Let a trailing save land, then make sure the sidecar is stored.
      await sleep(6000);
      const { access } = await token("admin");
      const side = await fetch(`${API}/api/v1/files/collaboration?path=${encodeURIComponent(bookPath(pages))}&format=yjs`, { headers: { Authorization: `Bearer ${access}` } });
      const sideBytes = (await side.arrayBuffer()).byteLength;
      const row = { pages, words, chapters, figures: figN, links, comments: added, markedNodes, markdownBytes: Buffer.byteLength(markdown), firstOpenMs: openMs, savePutBytes: (req.postDataBuffer() ?? Buffer.alloc(0)).byteLength, sidecarStatus: side.status, sidecarBytes: sideBytes };
      console.log(JSON.stringify(row));
      recipe.books.push(row);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  writeJson(`seed-${sizes.join("-")}.json`, recipe);
}

main().catch((e) => { console.error(e); process.exit(1); });
