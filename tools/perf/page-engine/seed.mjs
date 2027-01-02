// Docs page engine bench (#3308): seed the books and the shapes document into the local stack.
//   node tools/perf/page-engine/seed.mjs [pages...]      (default: 100 500 1000, plus shapes)
//
// 1. Four figures into the Team drive (WebDAV), their FileNode ids read over JMAP.
// 2. Each book's Markdown (`book-md.mjs`, deterministic) into `/groups/team/Book Bench/`.
// 3. The shapes document is built in the real app (the editor parses its HTML) and saved by
//    the editor. Books are Markdown only: every run opens them the same way (the editor builds
//    the Y.Doc from the Markdown), with either engine.
// The shapes document holds what the books lack: nested lists, a quote, a code block, empty
// paragraphs, hard line breaks, a 70-row table, a row taller than a page, forced breaks.
import zlib from "node:zlib";
import { bookMarkdown } from "./book-md.mjs";
import {
  BOOK_DIR, SHAPES_PATH, SIZES, bookPath, chromium, dav, docsUrl, jmap, newUserContext, sleep, token, writeJson,
} from "./lib.mjs";

const sizes = process.argv.slice(2).map(Number).filter(Boolean);

function png(w, h, [r, g, b]) {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set([(r + x) & 255, g, (b + (x >> 2)) & 255], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = ~0;
    for (const x of buf) c = table[(c ^ x) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  };
  const chunk = (t, d) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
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

/** HTML of the shapes document, six times over. */
function shapesHtml() {
  const words = (n, s = 1) =>
    Array.from({ length: n }, (_, i) => ["harbour", "lantern", "winter", "quiet", "silver", "reason"][(i * 7 + s) % 6]).join(" ");
  const para = (n, s) => `<p>${words(n, s)}</p>`;
  let html = "";
  for (let rep = 0; rep < 6; rep++) {
    html += `<h2>Shapes ${rep}</h2>` + para(400, rep) + para(300, rep + 1);
    html += `<p>${words(30, rep)}<br>${words(20, rep + 1)}<br>${words(45, rep + 2)}</p>`;
    html += `<ul>${Array.from({ length: 40 }, (_, i) => `<li><p>${words(12 + (i % 5) * 9, i)}</p></li>`).join("")}</ul>`;
    html += `<ol>${Array.from({ length: 15 }, (_, i) => `<li><p>${words(30, i)}</p><ul><li><p>${words(20, i + 1)}</p></li></ul></li>`).join("")}</ol>`;
    html += `<blockquote>${Array.from({ length: 12 }, (_, i) => para(60, i)).join("")}</blockquote>`;
    html += `<pre><code>${Array.from({ length: 90 }, (_, i) => `line ${i} ${words(6, i)}`).join("\n")}</code></pre>`;
    html += Array.from({ length: 25 }, () => "<p></p>").join("") + para(80, rep);
    html += `<table><tbody>${Array.from({ length: 70 }, (_, i) => `<tr><td><p>${words(4 + (i % 3) * 10, i)}</p></td><td><p>${words(8, i + 2)}</p></td><td><p>${i}</p></td></tr>`).join("")}</tbody></table>`;
    html += `<table><tbody><tr><td><p>${words(1600, rep)}</p></td><td><p>tall row</p></td></tr></tbody></table>`;
    html += para(120, rep) + `<div data-type="page-break"></div>` + para(50, rep);
    html += `<div data-type="page-break"></div><div data-type="page-break"></div>` + para(40, rep);
    html += `<h3>After breaks ${rep}</h3>` + para(200, rep + 2);
  }
  return html;
}

/** Open `apiPath`, run `edit` in the page, and wait for the editor's own save to land. */
async function openAndSave(browser, apiPath, edit, arg) {
  const context = await newUserContext(browser, "admin");
  const page = await context.newPage();
  page.setDefaultTimeout(600_000);
  await page.goto(docsUrl(apiPath));
  await page.locator(".ProseMirror[contenteditable='true']").first().waitFor();
  await sleep(3000);
  const saved = page.waitForResponse(
    (r) => r.url().includes("/files/collaboration") && r.request().method() === "PUT" && r.ok(),
  );
  const info = await page.evaluate(edit, arg);
  await saved;
  await sleep(3000);
  await context.close();
  return info;
}

function setShapes(html) {
  const editor = document.querySelector(".ProseMirror").editor;
  editor.commands.setContent(html);
  const types = {};
  editor.state.doc.forEach((n) => {
    types[n.type.name] = (types[n.type.name] ?? 0) + 1;
  });
  return types;
}

const browser = await chromium.launch();
const recipe = { books: [] };
try {
  const figures = await seedFigures();
  for (const pages of sizes.length ? sizes : SIZES) {
    const { markdown, words, chapters, figures: figN } = bookMarkdown(pages, { figures });
    await dav("PUT", bookPath(pages), markdown, "text/markdown; charset=utf-8");
    const row = { pages, words, chapters, figures: figN, markdownBytes: Buffer.byteLength(markdown) };
    console.log(JSON.stringify(row));
    recipe.books.push(row);
  }
  if (!sizes.length) {
    await dav("PUT", SHAPES_PATH, "Shapes\n", "text/markdown; charset=utf-8");
    recipe.shapes = await openAndSave(browser, SHAPES_PATH, setShapes, shapesHtml());
    console.log("shapes", JSON.stringify(recipe.shapes));
  }
} finally {
  await browser.close();
}
writeJson("seed.json", recipe);
