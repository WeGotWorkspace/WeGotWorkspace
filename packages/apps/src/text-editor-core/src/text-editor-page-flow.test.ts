import { describe, expect, it } from "vitest";
import {
  forcedBreakEnd,
  type PageBlock,
  PageFlow,
  type PageGeometry,
  pageAt,
  pageGeometry,
  pushPastBands,
} from "@/text-editor-core/src/text-editor-page-flow";

// Pages of 100px content and a 20px page-end band: page 0 content [0, 100), band
// [100, 120), page 1 content [120, 220), band [220, 240), ...
const G: PageGeometry = { firstBandTop: 100, period: 120, bandHeight: 20 };

/** A paragraph of `n` lines of 10px with `gap` before it. */
const para = (n: number, gap = 0): PageBlock => ({
  gapBefore: gap,
  height: n * 10,
  atoms: Array.from({ length: n }, (_, i) => ({ top: i * 10, bottom: i * 10 + 10 })),
});
const box = (h: number, gap = 0): PageBlock => ({
  gapBefore: gap,
  height: h,
  atoms: [{ top: 0, bottom: h }],
  wholeBox: true,
});
const forced = (): PageBlock => ({ gapBefore: 0, height: 0, atoms: [], forcedBreak: true });

function fullFlow(blocks: readonly PageBlock[]): PageFlow {
  const flow = new PageFlow(G);
  flow.setBlocks(blocks);
  return flow;
}

function expectSamePages(a: PageFlow, b: PageFlow) {
  expect(a.blockCount).toBe(b.blockCount);
  for (let i = 0; i < a.blockCount; i++) expect(a.pagesOf(i)).toEqual(b.pagesOf(i));
  expect(a.breaks()).toEqual(b.breaks());
  expect(a.pageCount).toBe(b.pageCount);
}

describe("pageGeometry", () => {
  it("derives bands from the page box: A4 with 1in margins and a 26px gap", () => {
    const g = pageGeometry(
      {
        width: (210 * 96) / 25.4,
        height: (297 * 96) / 25.4,
        margins: { top: 96, right: 96, bottom: 96, left: 96 },
        header: 0,
        footer: 0,
      },
      26,
    );
    expect(g.bandHeight).toBe(218);
    // 930.5197 px of content, snapped to 1/64 px as the browser lays it out.
    expect(g.firstBandTop).toBe(930.515625);
    expect(g.period).toBe(1148.515625);
  });

  it("takes margins, header and footer from the page box", () => {
    const g = pageGeometry(
      {
        width: 800,
        height: 1000,
        margins: { top: 50, right: 40, bottom: 70, left: 40 },
        header: 30,
        footer: 20,
      },
      26,
    );
    expect(g.firstBandTop).toBe(1000 - 50 - 70 - 30 - 20);
    expect(g.bandHeight).toBe(20 + 70 + 26 + 50 + 30);
    expect(g.period).toBe(1026);
  });
});

describe("pushPastBands", () => {
  it("leaves an atom that fits", () => expect(pushPastBands(G, 80, 100)).toBe(0));
  it("moves an atom that overlaps a band to the next page top", () =>
    expect(pushPastBands(G, 95, 105)).toBe(25));
  it("moves an atom that starts inside a band", () => expect(pushPastBands(G, 110, 115)).toBe(10));
  it("never moves an atom taller than a page", () => expect(pushPastBands(G, 50, 200)).toBe(0));
});

describe("pageAt", () => {
  it("counts the band with the page that ends there", () => {
    expect(pageAt(G, 99)).toBe(0);
    expect(pageAt(G, 110)).toBe(0);
    expect(pageAt(G, 125)).toBe(1);
  });
});

describe("forcedBreakEnd", () => {
  it("fills through the band to the next page's content", () =>
    expect(forcedBreakEnd(G, 30, false, true)).toBe(120));
  it("stops at the page end when nothing follows", () =>
    expect(forcedBreakEnd(G, 30, false, false)).toBe(100));
  it("belongs to the next page when it follows another break", () =>
    expect(forcedBreakEnd(G, 120, true, true)).toBe(240));
  it("uses the page end at the content bottom when the content ends right there", () =>
    expect(forcedBreakEnd(G, 100, false, true)).toBe(120));
});

describe("PageFlow", () => {
  it("splits a paragraph between lines at a page end", () => {
    const flow = fullFlow([para(15)]);
    expect(flow.breaks()).toEqual([{ block: 0, atom: 10, page: 1 }]);
    expect(flow.pagesOf(0)).toEqual([0, 1]);
    expect(flow.pageCount).toBe(2);
  });

  it("moves a whole box to the next page, block top included", () => {
    const flow = fullFlow([para(9), box(30)]);
    expect(flow.pagesOf(1)).toEqual([1, 1]);
    expect(flow.placement(1).top).toBe(120);
  });

  it("leaves an atom taller than a page where it is", () => {
    const flow = fullFlow([para(2), box(150)]);
    expect(flow.breaks()).toEqual([]);
    expect(flow.placement(1).top).toBe(20);
  });

  it("starts the next page after a forced break", () => {
    const flow = fullFlow([para(2), forced(), para(1)]);
    expect(flow.pagesOf(2)).toEqual([1, 1]);
    expect(flow.placement(2).top).toBe(120);
  });

  it("two forced breaks leave an empty page", () => {
    const flow = fullFlow([para(2), forced(), forced(), para(1)]);
    expect(flow.pagesOf(3)).toEqual([2, 2]);
    expect(flow.pageCount).toBe(3);
  });

  it("forced break at the end adds no page", () => {
    const flow = fullFlow([para(2), forced()]);
    expect(flow.pageCount).toBe(1);
  });

  it("refills a trailing forced break once content follows it", () => {
    const flow = fullFlow([para(2), forced()]);
    flow.replace(2, 0, [para(1)]);
    expectSamePages(flow, fullFlow([para(2), forced(), para(1)]));
  });

  it("reflows from the edit and stops when the cursor re-aligns", () => {
    // Page 0: 5 lines, a 40px box, then a 30px box that does not fit and starts page 1.
    const blocks = [para(5), box(40), box(30), ...Array.from({ length: 50 }, () => para(3, 5))];
    const flow = fullFlow(blocks);
    // The first box grows 3px: the second box still starts page 1, so nothing after it moves.
    const result = flow.replace(1, 1, [box(43)]);
    expectSamePages(flow, fullFlow([blocks[0], box(43), ...blocks.slice(2)]));
    expect(result.visited).toBeLessThanOrEqual(3);
    expect(flow.pagesOf(2)).toEqual([1, 1]);
  });

  it("random edits: incremental equals full reflow", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const make = (): PageBlock => {
      const r = rnd();
      if (r < 0.05) return forced();
      if (r < 0.2) return box(10 + Math.floor(rnd() * 60), 4);
      return para(1 + Math.floor(rnd() * 8), 4);
    };
    const blocks = Array.from({ length: 300 }, make);
    const flow = fullFlow(blocks);
    for (let n = 0; n < 400; n++) {
      const at = Math.floor(rnd() * blocks.length);
      const op = rnd();
      if (op < 0.6) {
        const next = make();
        blocks.splice(at, 1, next);
        flow.replace(at, 1, [next]);
      } else if (op < 0.8) {
        const next = [make(), make()];
        blocks.splice(at, 0, ...next);
        flow.replace(at, 0, next);
      } else if (blocks.length > 2) {
        blocks.splice(at, 1);
        flow.replace(at, 1, []);
      }
    }
    expectSamePages(flow, fullFlow(blocks));
  });

  it("places every block again for a new geometry", () => {
    const flow = fullFlow([para(15)]);
    flow.setGeometry({ firstBandTop: 50, period: 70, bandHeight: 20 });
    expect(flow.breaks()).toEqual([
      { block: 0, atom: 5, page: 1 },
      { block: 0, atom: 10, page: 2 },
    ]);
  });
});
