/**
 * SPIKE (#3308, not for main): page breaks as data.
 *
 * Today `tiptap-pagination-plus` makes breaks with full-width floats: the browser pushes every
 * line box (and every box that keeps its own layout, such as a table row or an image) that
 * would overlap a page end down past it. This module computes the same breaks in JS from a
 * cached, unpaginated measurement of the document:
 *
 * - a block is a list of atoms: its line boxes, or one whole box when it keeps its own layout;
 * - an atom that overlaps a page-end band moves to the top of the next page's content;
 * - an atom taller than a page's content area stays where it is (the float layout cannot place
 *   it either; page-rows stacks such table rows so their lines flow).
 *
 * The result is a list "atom k of block X starts page N" that screen (spacers), print
 * (`break-before`) and PDF can all derive from. After an edit only the changed blocks are
 * measured again; placement restarts at the first changed block and stops as soon as the
 * cursor before a later block is where it was, since everything after it is then unchanged.
 */

/** A line box or a whole box, in layout px from the top of its block's border box. */
export type Atom = { top: number; bottom: number };

/** One top-level block, measured without pages. */
export type BlockGeometry = {
  /** Distance from the previous block's bottom (or the content top) to this block's top. */
  gapBefore: number;
  height: number;
  atoms: readonly Atom[];
  /** The block is one whole box: it moves as a unit (its top moves with its only atom). */
  wholeBox?: boolean;
  /** A forced page break: what follows starts on the next page. */
  forcedBreak?: boolean;
};

/** Page ends as bands: page `k` ends at `firstBandTop + k * period` and its band is `bandHeight` tall. */
export type PageGeometry = { firstBandTop: number; period: number; bandHeight: number };

/** Where a block landed on the pages. */
export type PlacedBlock = {
  /** Cursor (previous bottom) before this block: the early-stop key. */
  cursorBefore: number;
  top: number;
  bottom: number;
  /** Atoms that a page end pushed: [atom index, push in px, page it starts]. */
  pushes: readonly (readonly [number, number, number])[];
};

/** One break: atom `atom` of block `block` starts page `page` (0-based). */
export type PageBreak = { block: number; atom: number; page: number };

const EPS = 0.01;

export function contentHeight(geometry: PageGeometry): number {
  return geometry.period - geometry.bandHeight;
}

/** Page (0-based) a y in paginated layout px falls on; a y inside a band belongs to the next page. */
export function pageAt(geometry: PageGeometry, y: number): number {
  const { firstBandTop, period, bandHeight } = geometry;
  if (y < firstBandTop + bandHeight - 0.5) return 0;
  return Math.floor((y + 0.5 - firstBandTop - bandHeight) / period) + 1;
}

/** Push that moves [top, bottom) out of every page-end band it overlaps. */
export function pushPastBands(geometry: PageGeometry, top: number, bottom: number): number {
  const { firstBandTop, period, bandHeight } = geometry;
  if (bottom - top > contentHeight(geometry) + 0.5) return 0;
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

/** Top of the next page's content strictly after y. */
function nextPageTop(geometry: PageGeometry, y: number): number {
  const { firstBandTop, period, bandHeight } = geometry;
  const k = Math.max(0, Math.ceil((y - firstBandTop + EPS) / period));
  return firstBandTop + k * period + bandHeight;
}

function placeBlock(
  geometry: PageGeometry,
  block: BlockGeometry,
  cursorBefore: number,
  contentFollows: boolean,
): PlacedBlock {
  const naturalTop = cursorBefore + block.gapBefore;
  let offset = 0;
  const pushes: [number, number, number][] = [];
  let firstAtomTop: number | null = null;
  block.atoms.forEach((atom, index) => {
    const top = naturalTop + atom.top + offset;
    const push = pushPastBands(geometry, top, naturalTop + atom.bottom + offset);
    if (push > 0) {
      offset += push;
      pushes.push([index, push, pageAt(geometry, top + push)]);
    }
    if (firstAtomTop == null) firstAtomTop = naturalTop + atom.top + offset;
  });
  let bottom = naturalTop + block.height + offset;
  const top =
    block.wholeBox && firstAtomTop != null ? firstAtomTop - (block.atoms[0]?.top ?? 0) : naturalTop;
  if (block.forcedBreak && contentFollows) bottom = Math.max(bottom, nextPageTop(geometry, top));
  return { cursorBefore, top, bottom, pushes };
}

export type ReflowResult = {
  /** Blocks placed again (the rest were reused). */
  visited: number;
  /** First and last block whose placement changed (-1 when none). */
  firstChanged: number;
  lastChanged: number;
};

/**
 * Breaks of one document. Holds the measured blocks and their placement; `replace` applies an
 * edit as "blocks [from, from + removed) became `blocks`" and reflows from there.
 */
export class PageFlow {
  private blocks: BlockGeometry[] = [];
  private placed: PlacedBlock[] = [];

  constructor(private readonly geometry: PageGeometry) {}

  setBlocks(blocks: readonly BlockGeometry[]): ReflowResult {
    this.blocks = [...blocks];
    this.placed = [];
    return this.reflow(0, this.blocks.length - 1);
  }

  replace(from: number, removed: number, blocks: readonly BlockGeometry[]): ReflowResult {
    this.blocks.splice(from, removed, ...blocks);
    const old = this.placed.splice(
      from,
      removed,
      ...blocks.map(() => null as unknown as PlacedBlock),
    );
    void old;
    return this.reflow(from, from + blocks.length - 1);
  }

  /** Place blocks from `from`; past `lastEdited`, stop once the cursor matches the old one. */
  private reflow(from: number, lastEdited: number): ReflowResult {
    let cursor = from > 0 ? this.placed[from - 1].bottom : 0;
    let visited = 0;
    let firstChanged = -1;
    let lastChanged = -1;
    for (let i = from; i < this.blocks.length; i++) {
      const previous = this.placed[i];
      if (i > lastEdited && previous && Math.abs(previous.cursorBefore - cursor) < EPS) break;
      const next = placeBlock(this.geometry, this.blocks[i], cursor, i < this.blocks.length - 1);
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

  /** [page of the block's top, page of its bottom], as the break comparison reads them. */
  pagesOf(index: number): [number, number] {
    const p = this.placed[index];
    return [pageAt(this.geometry, p.top), pageAt(this.geometry, p.bottom - 1)];
  }

  /** The breaks as data: "atom k of block X starts page N". */
  breaks(): PageBreak[] {
    const out: PageBreak[] = [];
    this.placed.forEach((p, block) => {
      for (const [atom, , page] of p.pushes) out.push({ block, atom, page });
    });
    return out;
  }

  placement(index: number): PlacedBlock {
    return this.placed[index];
  }
}

function samePlacement(a: PlacedBlock, b: PlacedBlock): boolean {
  return (
    Math.abs(a.top - b.top) < EPS &&
    Math.abs(a.bottom - b.bottom) < EPS &&
    a.pushes.length === b.pushes.length &&
    a.pushes.every(
      ([atom, push], i) => atom === b.pushes[i][0] && Math.abs(push - b.pushes[i][1]) < EPS,
    )
  );
}
