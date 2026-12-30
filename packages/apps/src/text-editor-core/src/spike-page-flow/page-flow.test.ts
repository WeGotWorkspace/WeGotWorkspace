import { describe, expect, it } from "vitest";
import {
  type BlockGeometry,
  PageFlow,
  type PageGeometry,
  pageAt,
  pushPastBands,
} from "./page-flow";

// Pages of 100px content, 20px page-end band: page 0 content [0, 100), band [100, 120), page 1 [120, 220) ...
const G: PageGeometry = { firstBandTop: 100, period: 120, bandHeight: 20 };

/** A paragraph of `n` lines of 10px with `gap` before it. */
const para = (n: number, gap = 0): BlockGeometry => ({
  gapBefore: gap,
  height: n * 10,
  atoms: Array.from({ length: n }, (_, i) => ({ top: i * 10, bottom: i * 10 + 10 })),
});
const box = (h: number, gap = 0): BlockGeometry => ({
  gapBefore: gap,
  height: h,
  atoms: [{ top: 0, bottom: h }],
  wholeBox: true,
});

describe("pushPastBands", () => {
  it("leaves an atom that fits", () => expect(pushPastBands(G, 80, 100)).toBe(0));
  it("moves an atom that overlaps a band to the next page top", () =>
    expect(pushPastBands(G, 95, 105)).toBe(25));
  it("never moves an atom taller than a page", () => expect(pushPastBands(G, 50, 200)).toBe(0));
});

describe("PageFlow", () => {
  it("splits a paragraph between lines at a page end", () => {
    const flow = new PageFlow(G);
    flow.setBlocks([para(15)]);
    expect(flow.breaks()).toEqual([{ block: 0, atom: 10, page: 1 }]);
    expect(flow.pagesOf(0)).toEqual([0, 1]);
    expect(flow.pageCount).toBe(2);
  });

  it("moves a whole box to the next page, block top included", () => {
    const flow = new PageFlow(G);
    flow.setBlocks([para(9), box(30)]);
    expect(flow.pagesOf(1)).toEqual([1, 1]);
    expect(flow.placement(1).top).toBe(120);
  });

  it("starts the next page after a forced break", () => {
    const flow = new PageFlow(G);
    flow.setBlocks([para(2), { gapBefore: 0, height: 0, atoms: [], forcedBreak: true }, para(1)]);
    expect(flow.pagesOf(2)).toEqual([1, 1]);
  });

  it("reflows from the edit and stops when the cursor re-aligns", () => {
    // Page 0: 5 lines, a 40px box, then a 30px box that does not fit and starts page 1.
    const blocks = [para(5), box(40), box(30), ...Array.from({ length: 50 }, () => para(3, 5))];
    const flow = new PageFlow(G);
    flow.setBlocks(blocks);
    // The first box grows 3px: the second box still starts page 1, so nothing after it moves.
    const result = flow.replace(1, 1, [box(43)]);
    const fresh = new PageFlow(G);
    fresh.setBlocks([blocks[0], box(43), ...blocks.slice(2)]);
    for (let i = 0; i < blocks.length; i++) expect(flow.pagesOf(i)).toEqual(fresh.pagesOf(i));
    expect(result.visited).toBe(2);
    expect(flow.pagesOf(2)).toEqual([1, 1]);
  });

  it("matches a full reflow after random edits", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const make = () =>
      rnd() < 0.15 ? box(10 + Math.floor(rnd() * 60), 4) : para(1 + Math.floor(rnd() * 8), 4);
    const blocks = Array.from({ length: 300 }, make);
    const flow = new PageFlow(G);
    flow.setBlocks(blocks);
    for (let n = 0; n < 200; n++) {
      const at = Math.floor(rnd() * blocks.length);
      const next = make();
      blocks.splice(at, 1, next);
      flow.replace(at, 1, [next]);
    }
    const fresh = new PageFlow(G);
    fresh.setBlocks(blocks);
    expect(flow.breaks()).toEqual(fresh.breaks());
    expect(flow.pageCount).toBe(fresh.pageCount);
  });

  it("counts a page from the bottom of each band", () => {
    expect(pageAt(G, 99)).toBe(0);
    expect(pageAt(G, 110)).toBe(0); // the band's footer half still counts as page 0, as breaks.mjs reads it
    expect(pageAt(G, 125)).toBe(1);
  });
});
