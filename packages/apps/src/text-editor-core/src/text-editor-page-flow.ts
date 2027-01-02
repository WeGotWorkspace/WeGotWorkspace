/**
 * Docs page engine (#3308): page breaks as data.
 *
 * `tiptap-pagination-plus` (the engine before) made breaks with one full-width float per page end: the browser
 * pushes every line box (and every box that keeps its own layout, such as a table row or an
 * image) that would overlap a page end down past it. This module computes the same breaks in
 * plain arithmetic, from the document measured once without pages:
 *
 * - a top-level block is a list of atoms: its line boxes, or one whole box;
 * - an atom that overlaps a page-end band moves to the top of the next page's content, and
 *   everything after it moves with it;
 * - an atom taller than a page's content area stays where it is (the float layout cannot place
 *   it either);
 * - a forced page break fills to the next page end, with the rules the old engine's
 *   `page-break-fill` plugin had.
 *
 * The result is a list "atom k of block X starts page N". After an edit only the changed
 * blocks are replaced; placement restarts at the first of them and stops as soon as a later
 * block starts where it did before, since everything after it is then unchanged.
 *
 * All values are layout px from the top of the first page's content area.
 */

/** A line box or a whole box, from the top of its block's border box. */
export type PageAtom = { top: number; bottom: number };

/**
 * The document node of a box atom, so a push can be drawn on it: its offset from the start of
 * its top-level block (0: the block itself) and its own top margin in layout px.
 */
export type PageBoxAnchor = { offset: number; marginTop: number };

/** One top-level block, measured without pages. */
export type PageBlock = {
  /** Distance from the previous block's bottom (or the content top) to this block's top. */
  gapBefore: number;
  height: number;
  atoms: readonly PageAtom[];
  /** The block is one whole box: its top moves with its only atom. */
  wholeBox?: boolean;
  /** A forced page break: what follows starts on the next page. */
  forcedBreak?: boolean;
  /** Per atom: the node to draw a push on when it is a box; null for a line. Placement ignores it. */
  anchors?: readonly (PageBoxAnchor | null)[];
};

/**
 * Page ends as bands: page `k` (0-based) ends at `firstBandTop + k * period`, and the band
 * (bottom margin, gap, next top margin) is `bandHeight` tall.
 */
export type PageGeometry = { firstBandTop: number; period: number; bandHeight: number };

/** Atom `atom` of block `block` was pushed by `push` px and starts page `page`. */
export type PagePush = { atom: number; push: number; page: number };

/** Where a block landed on the pages. */
export type PlacedBlock = {
  /** Bottom of the block before (the early-stop key). */
  cursorBefore: number;
  top: number;
  bottom: number;
  pushes: readonly PagePush[];
};

/** One break: atom `atom` of block `block` starts page `page` (0-based). */
export type PageBreak = { block: number; atom: number; page: number };

export type ReflowResult = {
  /** Blocks placed again; the rest were reused. */
  visited: number;
  /** First and last block whose placement changed, -1 when none did. */
  firstChanged: number;
  lastChanged: number;
};

const EPS = 0.01;
/** Half a pixel: the tolerance of the old float layout, kept for the same breaks. */
const HALF_PX = 0.5;

export function contentHeight(geometry: PageGeometry): number {
  return geometry.period - geometry.bandHeight;
}

/** Browsers lay out in 1/64 px: a page's content height is snapped to it, page after page. */
const LAYOUT_UNIT = 64;

/** Margins of a page, in layout px. */
export type PageMargins = { top: number; right: number; bottom: number; left: number };

/**
 * One page: its size and margins, and the header and footer bands inside the margins (0 when
 * there is none, as today). Everything that decides where a page ends comes from here.
 */
export type PageBox = {
  width: number;
  height: number;
  margins: PageMargins;
  header: number;
  footer: number;
};

/** Height of a page's body: the page less its margins and its header and footer bands. */
export function pageBodyHeight(box: PageBox): number {
  const { height, margins, header, footer } = box;
  return (
    Math.round((height - margins.top - margins.bottom - header - footer) * LAYOUT_UNIT) /
    LAYOUT_UNIT
  );
}

/**
 * Page geometry from the page box and the gap between two pages on screen. A page end's band
 * runs from the body's end through the footer, the bottom margin, the gap, the next top
 * margin and the next header.
 */
export function pageGeometry(box: PageBox, gap: number): PageGeometry {
  const { margins, header, footer } = box;
  const bandHeight = footer + margins.bottom + gap + margins.top + header;
  const body = pageBodyHeight(box);
  return { firstBandTop: body, period: body + bandHeight, bandHeight };
}

/** Page (0-based) that `y` falls on; a y inside a band belongs to the page before it ends. */
export function pageAt(geometry: PageGeometry, y: number): number {
  const { firstBandTop, period, bandHeight } = geometry;
  if (y < firstBandTop + bandHeight - HALF_PX) return 0;
  return Math.floor((y + HALF_PX - firstBandTop - bandHeight) / period) + 1;
}

/** Push that moves `[top, bottom)` out of every band it overlaps; 0 for an atom taller than a page. */
export function pushPastBands(geometry: PageGeometry, top: number, bottom: number): number {
  const { firstBandTop, period, bandHeight } = geometry;
  if (bottom - top > contentHeight(geometry) + HALF_PX) return 0;
  let push = 0;
  for (;;) {
    const k = Math.floor((bottom + push - firstBandTop) / period);
    let moved = false;
    for (const band of [k - 1, k]) {
      if (band < 0) continue;
      const bandTop = firstBandTop + band * period;
      const bandBottom = bandTop + bandHeight;
      if (top + push < bandBottom - EPS && bottom + push > bandTop + EPS) {
        push = bandBottom - top;
        moved = true;
        break;
      }
    }
    if (!moved) return push;
  }
}

/**
 * Where a forced break ends (as the old `page-break-fill` plugin had it): at the
 * first page end at or below the content before it, or the next one when it follows another
 * break (two breaks in a row leave an empty page). With content after it, it runs through the
 * band so the next block starts at the top of the next page; at the very end it stops at the
 * page end, so it adds no page.
 */
export function forcedBreakEnd(
  geometry: PageGeometry,
  contentBottom: number,
  afterAnotherBreak: boolean,
  contentFollows: boolean,
): number {
  const { firstBandTop, period, bandHeight } = geometry;
  const from = afterAnotherBreak ? contentBottom + HALF_PX : contentBottom - HALF_PX;
  const k = Math.max(0, Math.ceil((from - firstBandTop) / period));
  const endTop = firstBandTop + k * period;
  return contentFollows ? endTop + bandHeight : endTop;
}

function placeBlock(
  geometry: PageGeometry,
  block: PageBlock,
  cursorBefore: number,
  afterAnotherBreak: boolean,
  contentFollows: boolean,
): PlacedBlock {
  if (block.forcedBreak) {
    // Pulled up against the content before it, past that block's bottom margin.
    const bottom = forcedBreakEnd(geometry, cursorBefore, afterAnotherBreak, contentFollows);
    return { cursorBefore, top: cursorBefore, bottom, pushes: [] };
  }
  const naturalTop = cursorBefore + block.gapBefore;
  let offset = 0;
  let firstAtomTop: number | null = null;
  const pushes: PagePush[] = [];
  block.atoms.forEach((atom, index) => {
    const top = naturalTop + atom.top + offset;
    const push = pushPastBands(geometry, top, naturalTop + atom.bottom + offset);
    if (push > 0) {
      offset += push;
      pushes.push({ atom: index, push, page: pageAt(geometry, top + push) });
    }
    if (firstAtomTop == null) firstAtomTop = naturalTop + atom.top + offset;
  });
  const top =
    block.wholeBox && firstAtomTop != null ? firstAtomTop - (block.atoms[0]?.top ?? 0) : naturalTop;
  return { cursorBefore, top, bottom: naturalTop + block.height + offset, pushes };
}

function samePlacement(a: PlacedBlock, b: PlacedBlock): boolean {
  return (
    Math.abs(a.top - b.top) < EPS &&
    Math.abs(a.bottom - b.bottom) < EPS &&
    a.pushes.length === b.pushes.length &&
    a.pushes.every(
      (push, i) => push.atom === b.pushes[i].atom && Math.abs(push.push - b.pushes[i].push) < EPS,
    )
  );
}

/**
 * The breaks of one document. Holds the measured blocks and their placement; `replace`
 * applies an edit as "blocks `[from, from + removed)` became `blocks`" and reflows from there.
 */
export class PageFlow {
  private blocks: PageBlock[] = [];
  private placed: (PlacedBlock | undefined)[] = [];

  constructor(private geometry: PageGeometry) {}

  get blockCount(): number {
    return this.blocks.length;
  }

  /** New page geometry: every block is placed again. */
  setGeometry(geometry: PageGeometry): ReflowResult {
    this.geometry = geometry;
    this.placed = [];
    return this.reflow(0, this.blocks.length - 1);
  }

  setBlocks(blocks: readonly PageBlock[]): ReflowResult {
    this.blocks = [...blocks];
    this.placed = [];
    return this.reflow(0, this.blocks.length - 1);
  }

  replace(from: number, removed: number, blocks: readonly PageBlock[]): ReflowResult {
    this.blocks.splice(from, removed, ...blocks);
    this.placed.splice(from, removed, ...blocks.map(() => undefined));
    // A forced break right before the edit fills differently once content follows it, or not.
    const start = from > 0 && this.blocks[from - 1].forcedBreak ? from - 1 : from;
    return this.reflow(start, from + blocks.length - 1);
  }

  /** Place blocks from `from`; past `lastEdited`, stop once the cursor matches the old one. */
  private reflow(from: number, lastEdited: number): ReflowResult {
    let cursor = from > 0 ? (this.placed[from - 1]?.bottom ?? 0) : 0;
    let visited = 0;
    let firstChanged = -1;
    let lastChanged = -1;
    for (let i = from; i < this.blocks.length; i++) {
      const previous = this.placed[i];
      // The block right after the edit is always placed again: whether the block before it is
      // a forced break may have changed. A forced break depends on the block before it, so
      // never stop right after one.
      const afterBreak = i > 0 && this.blocks[i - 1].forcedBreak === true;
      if (
        i > lastEdited + 1 &&
        previous &&
        !afterBreak &&
        Math.abs(previous.cursorBefore - cursor) < EPS
      ) {
        break;
      }
      const next = placeBlock(
        this.geometry,
        this.blocks[i],
        cursor,
        afterBreak,
        i < this.blocks.length - 1,
      );
      visited += 1;
      if (!previous || !samePlacement(previous, next)) {
        if (firstChanged < 0) firstChanged = i;
        lastChanged = i;
      }
      this.placed[i] = next;
      cursor = next.bottom;
    }
    return { visited, firstChanged, lastChanged };
  }

  get pageCount(): number {
    const last = this.placed.at(-1);
    return last ? pageAt(this.geometry, last.bottom - 1) + 1 : 1;
  }

  /** `[page of the block's top, page of its bottom]`, as the break comparison reads them. */
  pagesOf(index: number): [number, number] {
    const placed = this.placement(index);
    return [pageAt(this.geometry, placed.top), pageAt(this.geometry, placed.bottom - 1)];
  }

  block(index: number): PageBlock {
    const block = this.blocks[index];
    if (!block) throw new RangeError(`block ${index} does not exist`);
    return block;
  }

  placement(index: number): PlacedBlock {
    const placed = this.placed[index];
    if (!placed) throw new RangeError(`block ${index} is not placed`);
    return placed;
  }

  /** The breaks as data: "atom k of block X starts page N". */
  breaks(): PageBreak[] {
    const out: PageBreak[] = [];
    this.placed.forEach((placed, block) => {
      for (const { atom, page } of placed?.pushes ?? []) out.push({ block, atom, page });
    });
    return out;
  }
}
