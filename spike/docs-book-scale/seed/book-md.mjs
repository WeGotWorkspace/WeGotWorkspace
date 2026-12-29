// Spike only: deterministic book-like Markdown at a given page count (~500 words a page).
// Chapters (H1) every 20 pages, sections (H2) every ~3 pages, subsections (H3), paragraphs
// with bold, italic and links, bullet and numbered lists, a table every 10 pages and a
// figure every 20 pages. Same seed, same pages => same bytes.
//
//   import { bookMarkdown } from "./book-md.mjs";
//   bookMarkdown(500, { figures: ["drive:fn-…", …] })

export const WORDS_PER_PAGE = 500;

function prng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VOCAB = (
  "the of and to in a is that for it as was with be by on not he this are or his from at which but have an they " +
  "you were her she there one all we their has been would will more if no when what so who about can out them " +
  "river harbour winter letter morning evening village market station garden window kitchen council journey " +
  "mother father brother sister captain doctor teacher farmer stranger neighbour soldier merchant sailor " +
  "remembered wondered carried followed promised listened answered noticed travelled returned whispered " +
  "quiet bright narrow ancient heavy careful sudden distant golden silver broken patient restless honest " +
  "history evidence argument chapter season question answer reason silence weather harvest lantern bridge " +
  "slowly quickly finally almost perhaps nearly rarely always often never together already outside beneath"
).split(" ");

const TITLES = "Arrival Harbour Winter Letters Crossing Market Council Lantern Bridge Harvest Return Silence Storm Archive Departure".split(" ");

export function bookMarkdown(pages, { figures = [], seed = 20261229 } = {}) {
  const rnd = prng(seed);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const word = () => pick(VOCAB);
  let linkN = 0;
  const sentence = () => {
    const n = 8 + Math.floor(rnd() * 14);
    const ws = Array.from({ length: n }, word);
    const r = rnd();
    if (r < 0.08) ws[2] = `**${ws[2]}**`;
    else if (r < 0.15) ws[3] = `*${ws[3]}*`;
    else if (r < 0.17) ws[4] = `[${ws[4]}](https://example.org/notes/${++linkN})`;
    const s = ws.join(" ");
    return s[0].toUpperCase() + s.slice(1) + (rnd() < 0.1 ? "?" : ".");
  };
  const wc = (s) => s.split(/\s+/).filter(Boolean).length;
  const paragraph = () => Array.from({ length: 3 + Math.floor(rnd() * 5) }, sentence).join(" ");

  const target = pages * WORDS_PER_PAGE;
  const blocks = [];
  let words = 0;
  let page = 0;
  let chapter = 0;
  let section = 0;
  let nextSection = 0;
  let nextList = 1;
  let nextOrdered = 3;
  let nextTable = 5;
  let nextFigure = 9;
  let figureN = 0;
  const push = (md) => {
    blocks.push(md);
    words += wc(md);
    page = Math.floor(words / WORDS_PER_PAGE);
  };
  while (words < target) {
    if (page >= chapter * 20) {
      chapter++;
      section = 0;
      push(`# Chapter ${chapter}: ${pick(TITLES)} ${pick(TITLES).toLowerCase()}`);
      nextSection = page + 3;
      push(paragraph());
      continue;
    }
    if (page >= nextSection) {
      section++;
      push(`## ${chapter}.${section} ${pick(TITLES)}`);
      nextSection = page + 2 + Math.floor(rnd() * 3);
      if (rnd() < 0.4) {
        push(paragraph());
        push(`### ${pick(TITLES)} and ${pick(TITLES).toLowerCase()}`);
      }
    }
    if (page >= nextList) {
      push(Array.from({ length: 3 + Math.floor(rnd() * 4) }, () => `- ${sentence()}`).join("\n"));
      nextList = page + 2;
    } else if (page >= nextOrdered) {
      push(Array.from({ length: 3 + Math.floor(rnd() * 3) }, (_, i) => `${i + 1}. ${sentence()}`).join("\n"));
      nextOrdered = page + 4;
    } else if (page >= nextTable) {
      const head = "| Year | Place | Count | Note |\n| --- | --- | --- | --- |";
      const rows = Array.from({ length: 5 }, (_, i) =>
        `| ${1890 + chapter + i} | ${pick(TITLES)} | ${Math.floor(rnd() * 900)} | ${word()} ${word()} ${word()} |`,
      );
      push([head, ...rows].join("\n"));
      nextTable = page + 10;
    } else if (page >= nextFigure && figures.length) {
      push(`![Figure ${++figureN}](${figures[figureN % figures.length]})`);
      push(`*Figure ${figureN}. ${sentence()}*`);
      nextFigure = page + 20;
    }
    push(paragraph());
  }
  return { markdown: blocks.join("\n\n") + "\n", words, chapters: chapter, figures: figureN, links: linkN };
}

// CLI: node book-md.mjs <pages> > book.md
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = bookMarkdown(Number(process.argv[2] ?? 100));
  process.stdout.write(r.markdown);
  process.stderr.write(`${r.words} words, ${r.chapters} chapters, ${r.markdown.length} bytes\n`);
}
