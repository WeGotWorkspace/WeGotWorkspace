// Docs page engine bench (#3308): block-on-page diff between the library and the engine.
// For each top-level block, the page its top is on and the page its bottom is on. The
// reference is the library at full width (a page is a printed page): the engine must match
// it there, and in every narrower window too (the page scales; it does not reflow).
//
//   node tools/perf/page-engine/compare.mjs [100 500 1000 shapes]
//   env: WIDTHS=1280,600 (the first is the reference width)  PAPER=a4  RENDER=1  BENCH_OUT=<dir>
// Exits 1 when any block differs.
import { SHAPES_PATH, SIZES, bookPath, chromium, newUserContext, openAndSettle, writeJson } from "./lib.mjs";

const args = process.argv.slice(2);
const docs = args.length ? args : [...SIZES.map(String), "shapes"];
const widths = (process.env.WIDTHS ?? "1280,600").split(",").map(Number);
const paper = process.env.PAPER ?? "a4";
// RENDER=1: read the engine's pages as drawn (page ends in the DOM), as the library's are.
const rendered = process.env.RENDER === "1";

async function read(browser, apiPath, engine, width) {
  const context = await newUserContext(browser, "admin", { engine, paper, width });
  const page = await context.newPage();
  page.setDefaultTimeout(900_000);
  try {
    const open = await openAndSettle(page, apiPath, { paper });
    const result = await page.evaluate((r) => window.__pages.blocks(r), rendered);
    return { ...open, ...result };
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
const rows = [];
let failed = false;
try {
  for (const doc of docs) {
    const apiPath = doc === "shapes" ? SHAPES_PATH : bookPath(Number(doc));
    const lib = await read(browser, apiPath, "library", widths[0]);
    // A document that did not open shows one empty paragraph: no comparison, a failure.
    if (lib.blocks.length < 2) throw new Error(`${doc}: the document did not open (is it seeded?)`);
    for (const width of widths) {
      const eng = await read(browser, apiPath, "engine", width);
      const diffs = [];
      const n = Math.max(lib.blocks.length, eng.blocks.length);
      for (let i = 0; i < n; i++) {
        const a = lib.blocks[i];
        const b = eng.blocks[i];
        if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) diffs.push({ block: i, library: a, engine: b });
      }
      // Pages that hold content. The library can draw an empty page past the end (its page
      // count settles in a capped number of passes): reported, not compared.
      const contentPages = (r) => Math.max(0, ...r.blocks.map((b) => b[1])) + 1;
      const row = {
        doc,
        width,
        referenceWidth: widths[0],
        paper,
        blocks: [lib.blocks.length, eng.blocks.length],
        pages: [contentPages(lib), contentPages(eng)],
        drawnPages: [lib.pageCount, eng.pageCount],
        differingBlocks: diffs.length,
        firstDiffs: diffs.slice(0, 8),
      };
      if (diffs.length || row.pages[0] !== row.pages[1]) failed = true;
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
} finally {
  await browser.close();
}
writeJson(`compare-${paper}${rendered ? "-rendered" : ""}-${docs.join("-")}.json`, rows);
console.log(`\n| Document | Engine window | Pages with content (library at ${widths[0]} px / engine) | Pages drawn by the library | Blocks | Differing blocks |`);
console.log("|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(`| ${r.doc} | ${r.width} px | ${r.pages[0]} / ${r.pages[1]} | ${r.drawnPages[0]} | ${r.blocks[0]} | ${r.differingBlocks} |`);
}
process.exit(failed ? 1 : 0);
