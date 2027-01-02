// Docs page engine bench (#3308): block-on-page diff against the old engine's breaks.
// For each top-level block, the page its top is on and the page its bottom is on, read from
// the page ends as drawn. The reference is `tiptap-pagination-plus` at full width (a page is a
// printed page), saved in `reference/`: the engine must match it there, and in every narrower
// window too (the page scales; it does not reflow).
//
//   node tools/perf/page-engine/compare.mjs [100 500 1000 shapes]
//   env: WIDTHS=1280,600  PAPER=a4  DATA=1 (the engine's breaks as data, not as drawn)
//        RECORD=1 (save the reference from a build that still has the library)  BENCH_OUT=<dir>
// Exits 1 when any block differs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHAPES_PATH, SIZES, bookPath, sleep, chromium, newUserContext, openAndSettle, writeJson } from "./lib.mjs";

const args = process.argv.slice(2);
const docs = args.length ? args : [...SIZES.map(String), "shapes"];
const widths = (process.env.WIDTHS ?? "1280,600").split(",").map(Number);
const paper = process.env.PAPER ?? "a4";
const rendered = process.env.DATA !== "1";
const record = process.env.RECORD === "1";
const REFERENCE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "reference");
const REFERENCE_WIDTH = 1280;
const referenceFile = (doc) => path.join(REFERENCE_DIR, `${paper}-${doc}.json`);

async function read(browser, apiPath, engine, width) {
  const context = await newUserContext(browser, "admin", { engine, paper, width });
  const page = await context.newPage();
  page.setDefaultTimeout(900_000);
  try {
    const open = await openAndSettle(page, apiPath, { paper });
    const readBlocks = () => page.evaluate((r) => window.__pages.blocks(r), engine === "library" || rendered);
    const result = await readBlocks();
    // Read again a little later: a second read that differs means the first caught a redraw.
    const again = engine === "library" ? null : (await sleep(5000), await readBlocks());
    const changed = again ? JSON.stringify(again.blocks) !== JSON.stringify(result.blocks) : false;
    if (changed) console.error(`${apiPath} ${width}: the drawing changed between two reads 5 s apart`);
    return { ...open, ...result, later: changed ? again : null };
  } finally {
    await context.close();
  }
}

/** The old engine's breaks: recorded now (RECORD=1), or read from `reference/`. */
async function reference(browser, doc, apiPath) {
  if (!record) return JSON.parse(readFileSync(referenceFile(doc), "utf8"));
  const lib = await read(browser, apiPath, "library", REFERENCE_WIDTH);
  // A document that did not open shows one empty paragraph: no comparison, a failure.
  if (lib.blocks.length < 2) throw new Error(`${doc}: the document did not open (is it seeded?)`);
  mkdirSync(REFERENCE_DIR, { recursive: true });
  const saved = { doc, paper, width: REFERENCE_WIDTH, pageCount: lib.pageCount, blocks: lib.blocks };
  writeFileSync(referenceFile(doc), `${JSON.stringify(saved)}\n`);
  return saved;
}

const browser = await chromium.launch();
const rows = [];
let failed = false;
try {
  for (const doc of docs) {
    const apiPath = doc === "shapes" ? SHAPES_PATH : bookPath(Number(doc));
    const lib = await reference(browser, doc, apiPath);
    for (const width of widths) {
      const eng = await read(browser, apiPath, "engine", width);
      if (eng.blocks.length < 2) throw new Error(`${doc}: the document did not open (is it seeded?)`);
      const diffsOf = (blocks) => {
        const out = [];
        const n = Math.max(lib.blocks.length, blocks.length);
        for (let i = 0; i < n; i++) {
          const a = lib.blocks[i];
          const b = blocks[i];
          if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) out.push({ block: i, library: a, engine: b });
        }
        return out;
      };
      const diffs = diffsOf(eng.blocks);
      // Pages that hold content. The library could draw an empty page past the end (its page
      // count settled in a capped number of passes): reported, not compared.
      const contentPages = (r) => Math.max(0, ...r.blocks.map((b) => b[1])) + 1;
      const row = {
        doc,
        width,
        referenceWidth: REFERENCE_WIDTH,
        paper,
        blocks: [lib.blocks.length, eng.blocks.length],
        pages: [contentPages(lib), contentPages(eng)],
        drawnPages: [lib.pageCount, eng.pageCount],
        differingBlocks: diffs.length,
        firstDiffs: diffs.slice(0, 8),
        // Set when the drawing changed between two reads: the differing blocks 5 s later.
        differingLater: eng.later ? diffsOf(eng.later.blocks).length : undefined,
      };
      if (diffs.length || row.pages[0] !== row.pages[1]) failed = true;
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
} finally {
  await browser.close();
}
writeJson(`compare-${paper}${rendered ? "" : "-data"}-${docs.join("-")}.json`, rows);
console.log(`\n| Document | Engine window | Pages with content (library at ${REFERENCE_WIDTH} px / engine) | Pages drawn (library / engine) | Blocks | Differing blocks |`);
console.log("|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(`| ${r.doc} | ${r.width} px | ${r.pages[0]} / ${r.pages[1]} | ${r.drawnPages[0]} / ${r.drawnPages[1]} | ${r.blocks[0]} | ${r.differingBlocks} |`);
}
process.exit(failed ? 1 : 0);
