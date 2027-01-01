import type { Transaction } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { textEditorScreenScale } from "@/text-editor-core/src/text-editor-fit-scale";
import type { PageFlow } from "@/text-editor-core/src/text-editor-page-flow";

/**
 * Far pages (#3308, prototype): text blocks a few screens away from the viewport skip layout,
 * paint and selection work (`content-visibility: hidden`). On a 1,000-page book that browser
 * work is a large part of every key.
 *
 * The browser is not asked to watch the blocks (`content-visibility: auto` checks every block
 * against the viewport every frame). The engine knows where each block sits, so only the blocks
 * near the viewport get a decoration (`data-page-near`); a stylesheet rule hides the other text
 * blocks once the root has `text-editor-page-far`. A hidden block keeps the height it was last
 * rendered at (`contain-intrinsic-block-size: auto`), so nothing moves.
 *
 * - Only text blocks (`p`, headings, `pre`) are hidden, at the top level and inside lists and
 *   quotes: their children's margins stay inside them. One that holds an image stays. One that
 *   crosses a page end is hidden with its spacer; when the engine changes a spacer in a hidden
 *   block, that block is shown for a moment so the browser takes its new height.
 * - Every block a transaction touches is near for a moment, so it renders, the engine measures
 *   it rendered, and the browser remembers its new height.
 * - A full measure (font, width, page setup) turns hiding off first; it comes back two frames
 *   later, once every block has been rendered and its height remembered.
 * - Screen only: print shows everything (the rule sits in `@media screen`).
 */

const NEAR_ATTR = "data-page-near";
export const PAGE_FAR_CLASS = "text-editor-page-far";
/** Blocks within this many screens of the viewport render. */
const NEAR_SCREENS = 3;
/** Sync again once the viewport moved this many screens from the last sync. */
const RESYNC_SCREENS = 1;
/** A touched block stays near this long (ms), past the frames that measure it. */
const TOUCHED_MS = 1000;

type NearSpec = { pageNear: true; touchedAt?: number };
/**
 * `set` and `pages` are changed in place by {@link PageFarBlocks}. `pages`: the editor has a page
 * flow. Without one nothing is hidden, so touched blocks are not tracked: thousands of top-level
 * decorations make every ProseMirror update slow.
 */
type NearState = { set: DecorationSet; pages: boolean };

export const pageNearKey = new PluginKey<NearState>("textEditorPageNear");

/** Prototype switch for measuring: localStorage `wgw.pageFar` = "0" turns it off. */
function pageFarEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("wgw.pageFar") !== "0";
  } catch {
    return true;
  }
}

function nearDecoration(from: number, to: number, touchedAt?: number): Decoration {
  const spec: NearSpec = touchedAt == null ? { pageNear: true } : { pageNear: true, touchedAt };
  return Decoration.node(from, to, { [NEAR_ATTR]: "" }, spec);
}

/** Map the near blocks; every top-level block the transaction touched is near too. */
function applyNear(tr: Transaction, state: NearState): NearState {
  if (!tr.docChanged) return state;
  const { doc } = tr;
  const set = state.set.map(tr.mapping, doc);
  if (!state.pages) return { set, pages: false };
  const touched = new Set<number>();
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, Math.min(rest.map(newStart, -1), doc.content.size));
      const to = Math.max(from, Math.min(rest.map(newEnd, 1), doc.content.size));
      const first = doc.resolve(from).index(0);
      const last = Math.min(doc.resolve(to).index(0), doc.childCount - 1);
      for (let i = first; i <= last; i++) touched.add(i);
    });
  });
  if (!touched.size) return { set, pages: true };
  const now = performance.now();
  const added: Decoration[] = [];
  doc.forEach((node, offset, index) => {
    if (touched.has(index)) added.push(nearDecoration(offset, offset + node.nodeSize, now));
  });
  return { set: set.add(doc, added), pages: true };
}

export function createPageNearPlugin(): Plugin<NearState> {
  const enabled = pageFarEnabled();
  return new Plugin<NearState>({
    key: pageNearKey,
    state: {
      init: () => ({ set: DecorationSet.empty, pages: false }),
      apply: (tr, state) => (enabled ? applyNear(tr, state) : state),
    },
    props: { decorations: (state) => pageNearKey.getState(state)?.set },
  });
}

/** First block whose bottom is at or below `y` (placements are in document order). */
function firstBelow(flow: PageFlow, y: number): number {
  let low = 0;
  let high = flow.blockCount;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (flow.placement(mid).bottom < y) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** First block whose top is below `y`. */
function firstAbove(flow: PageFlow, y: number): number {
  let low = 0;
  let high = flow.blockCount;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (flow.placement(mid).top <= y) low = mid + 1;
    else high = mid;
  }
  return low;
}

export class PageFarBlocks {
  private frame: number | null = null;
  private enabled = true;
  /** Frames left before hiding may start (after a full measure). */
  private warmup = 2;
  private lastTop: number | null = null;
  private lastKey = "";

  constructor(
    private readonly view: EditorView,
    private readonly flow: () => PageFlow | null,
  ) {
    this.enabled = pageFarEnabled();
    document.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    window.addEventListener("resize", this.onScroll, { passive: true });
  }

  private readonly onScroll = () => {
    if (this.frame != null) return;
    if (typeof requestAnimationFrame !== "function") return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (!this.view.isDestroyed) this.sync();
    });
  };

  /** Sync in the next frame (after an edit or a redraw). */
  later() {
    this.onScroll();
  }

  /** Render every block (before a full measure); hiding resumes a couple of frames later. */
  showAll() {
    this.view.dom.classList.remove(PAGE_FAR_CLASS);
    this.warmup = 2;
    this.lastTop = null;
    this.later();
  }

  sync() {
    const flow = this.flow();
    const { view } = this;
    const box = pageNearKey.getState(view.state);
    if (!this.enabled || !flow) {
      view.dom.classList.remove(PAGE_FAR_CLASS);
      this.warmup = 2;
      if (box) box.pages = false;
      if (box && box.set !== DecorationSet.empty) this.dispatch(DecorationSet.empty, false);
      return;
    }
    if (box) box.pages = true;
    // The flow lags the document for a moment: try again next frame, hiding as it was.
    if (flow.blockCount !== view.state.doc.childCount) {
      this.later();
      return;
    }
    const scale = textEditorScreenScale(view.dom) || 1;
    const screen = window.innerHeight / scale;
    const top = -view.dom.getBoundingClientRect().top / scale;
    const near = pageNearKey.getState(view.state)?.set ?? DecorationSet.empty;
    const now = performance.now();
    const touched = near.find(undefined, undefined, (spec: NearSpec) => spec.touchedAt != null);
    const fresh = touched.filter((deco) => now - (deco.spec as NearSpec).touchedAt! < TOUCHED_MS);
    const moved = this.lastTop == null || Math.abs(top - this.lastTop) > RESYNC_SCREENS * screen;
    const { doc, selection } = view.state;
    const first = firstBelow(flow, top - NEAR_SCREENS * screen);
    const lastY = top + screen + NEAR_SCREENS * screen;
    const last = firstAbove(flow, lastY) - 1;
    const keep = new Set([
      doc.resolve(selection.from).index(0),
      doc.resolve(selection.to).index(0),
    ]);
    // A touched block that has had its moment only matters when it lies outside the window:
    // inside it, it renders anyway. So typing does not redraw on every key.
    const expiredOutside = touched.some((deco) => {
      if (now - (deco.spec as NearSpec).touchedAt! < TOUCHED_MS) return false;
      const index = doc.resolve(deco.from).index(0);
      return (index < first || index > last) && !keep.has(index);
    });

    if (moved || expiredOutside) {
      this.lastTop = top;
      const decos: Decoration[] = [...fresh];
      doc.forEach((node, offset, index) => {
        if ((index >= first && index <= last) || keep.has(index)) {
          decos.push(nearDecoration(offset, offset + node.nodeSize));
        }
      });
      const key = decos.map((deco) => deco.from).join(",");
      if (key !== this.lastKey) {
        this.lastKey = key;
        this.dispatch(DecorationSet.create(doc, decos));
      }
    }

    if (this.warmup > 0) {
      // Every block has to be rendered for a frame first, so the browser knows its height.
      this.warmup -= 1;
      this.later();
      return;
    }
    view.dom.classList.add(PAGE_FAR_CLASS);
    if (fresh.length) this.later();
  }

  /**
   * Show the given top-level blocks for a moment: a hidden block whose page end moved away
   * (its spacer gone) would keep the taller height it was last rendered at.
   */
  touch(indexes: readonly number[]) {
    if (!indexes.length) return;
    if (!this.view.dom.classList.contains(PAGE_FAR_CLASS)) {
      // Everything renders now; hiding waits a couple of frames more, so the browser has these
      // blocks' new heights before they are hidden.
      this.warmup = Math.max(this.warmup, 2);
      this.later();
      return;
    }
    const wanted = new Set(indexes);
    const now = performance.now();
    const added: Decoration[] = [];
    const { doc } = this.view.state;
    doc.forEach((node, offset, index) => {
      if (wanted.has(index)) added.push(nearDecoration(offset, offset + node.nodeSize, now));
    });
    const set = (pageNearKey.getState(this.view.state)?.set ?? DecorationSet.empty).add(doc, added);
    // Called right after the engine's own redraw, with the view's state current: no flush, which
    // could move the document on and drop these blocks.
    this.dispatch(set, false);
    this.later();
  }

  /**
   * The page-end spacers in top-level blocks `[from, to)`: for each element holding one, its
   * block and the spacers' height. A hidden block keeps its height, so a spacer that comes, goes
   * or changes height inside one must show that block for a moment.
   */
  static spacers(
    elements: { get(index: number): Element | null | undefined },
    from: number,
    to: number,
  ): Map<Element, { index: number; height: string }> {
    const out = new Map<Element, { index: number; height: string }>();
    for (let i = from; i < to; i++) {
      for (const spacer of elements.get(i)?.querySelectorAll(".text-editor-page-spacer") ?? []) {
        const parent = spacer.parentElement;
        if (!parent) continue;
        const height = (spacer as HTMLElement).style.height;
        const seen = out.get(parent);
        out.set(parent, { index: i, height: seen ? `${seen.height}+${height}` : height });
      }
    }
    return out;
  }

  /** Blocks whose spacers differ between two readings. */
  static spacersChanged(
    before: Map<Element, { index: number; height: string }>,
    after: Map<Element, { index: number; height: string }>,
  ): number[] {
    const out = new Set<number>();
    for (const [el, was] of before) {
      if (after.get(el)?.height !== was.height) out.add(was.index);
    }
    for (const [el, now] of after) {
      if (before.get(el)?.height !== now.height) out.add(now.index);
    }
    return [...out];
  }

  get active(): boolean {
    return this.view.dom.classList.contains(PAGE_FAR_CLASS);
  }

  private dispatch(set: DecorationSet, flush = true) {
    const doc = this.view.state.doc;
    // A key or click the view has not read yet would be undone by drawing the older state
    // (its selection goes back into the DOM): let the view read it first.
    if (flush) (this.view as unknown as { domObserver?: { flush(): void } }).domObserver?.flush();
    // The page decorations' trick: no transaction, so no history entry and no collab step.
    const current = pageNearKey.getState(this.view.state);
    if (!current) return;
    if (this.view.state.doc !== doc) {
      // The positions were worked out on the older document: work them out again.
      this.lastTop = null;
      this.lastKey = "";
      this.later();
      return;
    }
    current.set = set;
    this.view.updateState(this.view.state);
  }

  destroy() {
    document.removeEventListener("scroll", this.onScroll, { capture: true });
    window.removeEventListener("resize", this.onScroll);
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.view.dom.classList.remove(PAGE_FAR_CLASS);
  }
}
