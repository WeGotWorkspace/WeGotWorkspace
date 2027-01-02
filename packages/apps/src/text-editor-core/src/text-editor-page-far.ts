import type { Transaction } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { DOMSerializer, type Node as PmNode } from "@tiptap/pm/model";
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type NodeViewConstructor,
} from "@tiptap/pm/view";
import { textEditorScreenScale } from "@/text-editor-core/src/text-editor-fit-scale";
import type { PageFlow } from "@/text-editor-core/src/text-editor-page-flow";
import { BlockEstimator } from "@/text-editor-core/src/text-editor-page-estimate";
import { showPageChrome } from "@/text-editor-core/src/text-editor-page-engine-render";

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
/** Far blocks are placeholders: the stylesheet's hiding is off. */
const PLACEHOLDERS_CLASS = "text-editor-page-placeholders";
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

/**
 * What the near plugin and the page engine share per editor: the plugin's node views draw far
 * blocks as placeholders from the first render, before the engine (a later plugin view) exists.
 */
export type PageVirtualShared = {
  /** Pages are on. */
  enabled: () => boolean;
  estimator: BlockEstimator;
  far: PageFarBlocks | null;
};

export function createPageVirtualShared(enabled: () => boolean): PageVirtualShared {
  return { enabled, estimator: new BlockEstimator(), far: null };
}

export function createPageNearPlugin(shared?: PageVirtualShared): Plugin<NearState> {
  const enabled = pageFarEnabled();
  // Far blocks are placeholders from the first render: a long book is never laid out whole.
  const nodeViews =
    shared && enabled && pageVirtualEnabled() ? virtualNodeViews(shared, {}) : undefined;
  return new Plugin<NearState>({
    key: pageNearKey,
    state: {
      init: () => ({ set: DecorationSet.empty, pages: false }),
      apply: (tr, state) => (enabled ? applyNear(tr, state) : state),
    },
    props: {
      decorations: (state) => pageNearKey.getState(state)?.set,
      nodeViews,
      // From the first render: a class added later restyles every element of the book.
      attributes: nodeViews ? { class: PLACEHOLDERS_CLASS } : undefined,
    },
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

/**
 * Spike (#3308): far top-level paragraphs and headings are not rendered at all, only an empty
 * element of the same height. localStorage `wgw.pageVirtual` = "0" keeps the CSS hiding only.
 */
export function pageVirtualEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("wgw.pageVirtual") !== "0";
  } catch {
    return true;
  }
}

const VIRTUAL_TYPES = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "blockquote",
  "codeBlock",
  // Not tables: their column widths are measured on the drawn table, after the engine measured
  // it; a table turned into a placeholder in between would keep a stale height.
];

/** The node views the view has without ours: its own props first, then its plugins'. */
function originalNodeViews(view: EditorView, own: Record<string, NodeViewConstructor> | null) {
  const out: Record<string, NodeViewConstructor> = {};
  view.someProp("nodeViews", (views) => {
    if (views === own) return;
    for (const name in views) {
      if (own && views[name] === own[name]) continue;
      if (!Object.prototype.hasOwnProperty.call(out, name)) out[name] = views[name]!;
    }
  });
  return out;
}

/** Where each top-level block starts, per document: built once, then searched. */
const blockStarts = new WeakMap<PmNode, Int32Array>();

function startsOf(doc: PmNode): Int32Array {
  let starts = blockStarts.get(doc);
  if (starts) return starts;
  starts = new Int32Array(doc.childCount);
  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    starts[i] = pos;
    pos += doc.child(i).nodeSize;
  }
  blockStarts.set(doc, starts);
  return starts;
}

/**
 * The index of the top-level block that contains `pos` (clamped to the document). Each node
 * view asks this on open: `doc.resolve` scans the top-level blocks from the start every time,
 * which over a 1,000-page Doc's 7,500 blocks added up to about a tenth of a second.
 */
export function topLevelIndex(doc: PmNode, pos: number): number {
  const starts = startsOf(doc);
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid]! <= pos) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

/** The index of the top-level block that starts at `pos`, or null when none does. */
export function topLevelBlockAt(doc: PmNode, pos: number): number | null {
  if (pos < 0 || pos >= doc.content.size) return null;
  const index = topLevelIndex(doc, pos);
  return startsOf(doc)[index] === pos ? index : null;
}

/** A book shorter than this renders whole on open; a longer one starts with placeholders. */
const EARLY_MIN_BLOCKS = 300;
/** On open, before the engine knows where the viewport is: the blocks this far down render. */
const EARLY_REAL_PX = 5000;
const earlyReal = new WeakMap<PmNode, number>();

/** How many blocks from the top render for real on open (estimated heights up to a point). */
function earlyRealCount(doc: PmNode, estimator: BlockEstimator): number {
  let count = earlyReal.get(doc);
  if (count != null) return count;
  let y = 0;
  count = 0;
  while (count < doc.childCount && y < EARLY_REAL_PX) y += estimator.height(doc.child(count++));
  earlyReal.set(doc, count);
  return count;
}

function virtualNodeViews(
  shared: PageVirtualShared,
  original: Record<string, NodeViewConstructor>,
): Record<string, NodeViewConstructor> {
  /** Height of the far block at `pos`, or null when it must render (near, split by a page end). */
  const farHeight = (
    view: EditorView,
    pos: number | undefined,
    decorations: readonly Decoration[],
  ): number | null => {
    if (pos == null || !shared.enabled()) return null;
    if (decorations.some((deco) => (deco.spec as Partial<NearSpec>).pageNear)) return null;
    const { doc, selection } = view.state;
    const index = topLevelBlockAt(doc, pos);
    if (index == null) return null;
    const far = shared.far;
    const flow = far?.flowReady() ?? null;
    if (far?.nearReady) {
      if (!far.active || !flow) return null;
    } else {
      // Open: no near set yet. A short book renders whole; a long one its first screens and
      // the selection's blocks, everything else as placeholders.
      if (doc.childCount < EARLY_MIN_BLOCKS) return null;
      if (index < earlyRealCount(doc, shared.estimator)) return null;
      if (index === topLevelIndex(doc, selection.from)) return null;
      if (index === topLevelIndex(doc, selection.to)) return null;
      if (!flow) return shared.estimator.height(doc.child(index));
    }
    const placed = flow.placement(index);
    const block = flow.block(index);
    if (block.forcedBreak) return null;
    // A push on a box is drawn as a margin or padding on the block: keep those blocks real.
    if (placed.pushes.some(({ atom }) => block.anchors?.[atom])) return null;
    return placed.bottom - placed.top;
  };
  /** The view the block would have without this: another node view, or its `toDOM`. */
  const base = (name: string): NodeViewConstructor =>
    original[name] ??
    ((node) => {
      const rendered = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
      return { dom: rendered.dom, contentDOM: rendered.contentDOM ?? null };
    });
  const create =
    (name: string): NodeViewConstructor =>
    (node, view, getPos, decorations, innerDecorations) => {
      const inner = base(name)(node, view, getPos, decorations, innerDecorations);
      let height = farHeight(view, getPos(), decorations);
      let current: PmNode = node;
      if (height == null) {
        // Its page ends may have been drawn while it was a placeholder (with nothing inside
        // to draw them on): draw them again now that it has content.
        const pos = getPos();
        if (pos != null && shared.far?.active) shared.far.cameNear(pos);
        const near: NodeView = {
          dom: inner.dom,
          contentDOM: inner.contentDOM ?? null,
          update: (next, decos, innerDecos) => {
            if (next.type !== current.type) return false;
            if (farHeight(view, getPos(), decos) != null) return false;
            if (inner.update) {
              const kept = inner.update(next, decos, innerDecos);
              if (kept) current = next;
              return kept;
            }
            if (!next.sameMarkup(current)) return false;
            current = next;
            return true;
          },
        };
        if (inner.selectNode) near.selectNode = () => inner.selectNode!();
        if (inner.deselectNode) near.deselectNode = () => inner.deselectNode!();
        if (inner.setSelection) near.setSelection = (a, h, r) => inner.setSelection!(a, h, r);
        if (inner.stopEvent) near.stopEvent = (event) => inner.stopEvent!(event);
        if (inner.ignoreMutation) near.ignoreMutation = (m) => inner.ignoreMutation!(m);
        if (inner.destroy) near.destroy = () => inner.destroy!();
        return near;
      }
      // Far: the block's own elements without their content (a table keeps its table, so its
      // margins collapse as drawn), at the height its placement has.
      inner.destroy?.();
      const dom = inner.dom as HTMLElement;
      (inner.contentDOM ?? dom).replaceChildren();
      dom.classList.add("text-editor-page-virtual");
      dom.style.height = `${snapHeight(height)}px`;
      dom.style.boxSizing = "border-box";
      // A heading keeps its name for screen readers (their list of headings covers the whole
      // Doc) and is not an empty heading.
      if (node.type.name === "heading") {
        if (node.textContent) dom.setAttribute("aria-label", node.textContent);
        else dom.setAttribute("aria-hidden", "true");
      }
      const far: NodeView = {
        dom,
        update: (next, decos) => {
          if (next !== current) return false;
          const now = farHeight(view, getPos(), decos);
          if (now == null) return false;
          // Still far at another height (the open's estimate, then the measured one): resize.
          if (now !== height) {
            height = now;
            dom.style.height = `${snapHeight(now)}px`;
          }
          return true;
        },
        ignoreMutation: () => true,
        stopEvent: () => false,
      };
      return far;
    };
  return Object.fromEntries(VIRTUAL_TYPES.map((name) => [name, create(name)]));
}

/** Browsers lay out in 1/64 px. */
function snapHeight(height: number): number {
  return Math.round(height * 64) / 64;
}

export class PageFarBlocks {
  private virtualInstalled = false;
  private ownViews: Record<string, NodeViewConstructor> | null = null;

  private frame: number | null = null;
  private enabled = true;
  /** Frames left before hiding may start (after a full measure). */
  /** Placeholders take their height from the flow: no frames for the browser to remember it. */
  private readonly warmupFrames = pageVirtualEnabled() ? 0 : 2;
  private warmup = this.warmupFrames;
  private lastTop: number | null = null;
  private lastKey = "";

  /** The first near set was drawn: placeholders follow it (before, the open rules apply). */
  nearReady = false;
  private farOn = false;
  /** The near window's first and last block, once drawn. */
  nearRange: { first: number; last: number } | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly flow: () => PageFlow | null,
    /** Draw the page ends of top-level blocks `[from, to)` again (blocks that came near). */
    private readonly redraw: (from: number, to: number) => void = () => {},
    /** Every block was drawn again (new elements): node views that size themselves re-settle. */
    private readonly redrawnAll: () => void = () => {},
    private readonly shared: PageVirtualShared = createPageVirtualShared(() => true),
  ) {
    shared.far = this;
    this.enabled = pageFarEnabled();
    document.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    window.addEventListener("resize", this.onScroll, { passive: true });
  }

  /** The flow, when it matches the document. */
  flowReady(): PageFlow | null {
    const flow = this.flow();
    return flow && flow.blockCount === this.view.state.doc.childCount ? flow : null;
  }

  /** A block at `pos` was drawn for real while far blocks are placeholders. */
  cameNear(pos: number) {
    const { doc } = this.view.state;
    const index = topLevelBlockAt(doc, pos);
    if (index == null) return;
    this.redraw(index, index + 1);
  }

  /** Far blocks are placeholders from the first render (the near plugin's node views). */
  get placeholders(): boolean {
    return (
      this.enabled &&
      pageVirtualEnabled() &&
      this.view.someProp("nodeViews", (views) =>
        views === this.pluginViews() ? true : undefined,
      ) === true
    );
  }

  private pluginViews(): unknown {
    return pageNearKey.get(this.view.state)?.props.nodeViews;
  }

  private readonly onScroll = () => {
    if (this.frame != null) return;
    if (typeof requestAnimationFrame !== "function") return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (!this.view.isDestroyed) this.sync();
    });
  };

  /** Sync now, when placeholders need no warm-up (right after a full measure). */
  syncNow() {
    if (this.warmupFrames > 0 || this.view.isDestroyed) return;
    if (this.frame != null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.sync();
  }

  /** Sync in the next frame (after an edit or a redraw). */
  later() {
    this.onScroll();
  }

  /** Render every block (before a full measure); hiding resumes a couple of frames later. */
  showAll() {
    this.setFar(false);
    if (this.virtualInstalled) this.installVirtual();
    this.warmup = this.warmupFrames;
    this.lastTop = null;
    this.later();
  }

  sync() {
    const flow = this.flow();
    const { view } = this;
    const box = pageNearKey.getState(view.state);
    if (!this.enabled || !flow) {
      this.setFar(false);
      this.warmup = this.warmupFrames;
      this.nearReady = false;
      // Placeholders drawn on open, with no near set to change: draw every block again.
      if (view.dom.querySelector(":scope > .text-editor-page-virtual")) this.installVirtual();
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
    showPageChrome(view.dom, top - NEAR_SCREENS * screen, top + (NEAR_SCREENS + 1) * screen);
    // Placeholders from the open turn into the near set's now: the class first (after the
    // read above, which it would make lay out the whole book again), so a block redrawn while
    // the set is dispatched already reads it.
    if (this.placeholders && this.warmup === 0) this.setFar(true);
    // The view can write its class attribute again (its `attributes` prop changed).
    if (!view.dom.classList.contains(PLACEHOLDERS_CLASS) && this.placeholders)
      view.dom.classList.add(PLACEHOLDERS_CLASS);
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

    if (moved || expiredOutside || !this.nearReady) {
      this.lastTop = top;
      const decos: Decoration[] = [...fresh];
      doc.forEach((node, offset, index) => {
        if ((index >= first && index <= last) || keep.has(index)) {
          decos.push(nearDecoration(offset, offset + node.nodeSize));
        }
      });
      const key = decos.map((deco) => deco.from).join(",");
      if (key !== this.lastKey || !this.nearReady) {
        this.lastKey = key;
        this.nearRange = { first, last };
        this.nearReady = true;
        this.dispatch(DecorationSet.create(doc, decos));
        // A virtual block drew no page ends while far: draw the ones that came near.
        if (this.virtual) this.redraw(first, last + 1);
      }
    }

    if (this.warmup > 0) {
      // Every block has to be rendered for a frame first, so the browser knows its height.
      this.warmup -= 1;
      this.later();
      return;
    }
    const wasActive = this.active;
    this.setFar(true);
    if (!wasActive && pageVirtualEnabled() && !this.placeholders) this.installVirtual();
    if (fresh.length) this.later();
  }

  /**
   * Show the given top-level blocks for a moment: a hidden block whose page end moved away
   * (its spacer gone) would keep the taller height it was last rendered at.
   */
  touch(indexes: readonly number[]) {
    if (!indexes.length) return;
    if (!this.active) {
      // Everything renders now; hiding waits a couple of frames more, so the browser has these
      // blocks' new heights before they are hidden.
      this.warmup = Math.max(this.warmup, this.warmupFrames);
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

  /** Far blocks are placeholders (not only hidden): they take a new height, not a redraw. */
  get virtual(): boolean {
    return (this.virtualInstalled || this.placeholders) && this.active;
  }

  /** Give the placeholders among blocks `[from, to)` the height their placement now has. */
  resizeVirtual(
    elements: { get(index: number): Element | null | undefined },
    from: number,
    to: number,
  ) {
    const flow = this.flow();
    if (!flow) return;
    for (let i = from; i < to && i < flow.blockCount; i++) {
      const el = elements.get(i);
      if (!(el instanceof HTMLElement) || !el.classList.contains("text-editor-page-virtual"))
        continue;
      const placed = flow.placement(i);
      const height = `${snapHeight(placed.bottom - placed.top)}px`;
      if (el.style.height !== height) el.style.height = height;
    }
  }

  /** Draw every block again through the virtual node views (once hiding is on). */
  private installVirtual() {
    const { view } = this;
    const props = (
      view as unknown as { _props: { nodeViews?: Record<string, NodeViewConstructor> } }
    )._props;
    const original = originalNodeViews(view, this.ownViews);
    const own = virtualNodeViews(this.shared, original);
    const others = { ...props.nodeViews };
    for (const name of VIRTUAL_TYPES)
      if (this.ownViews?.[name] === others[name]) delete others[name];
    this.ownViews = own;
    this.virtualInstalled = true;
    // A new constructor makes the view draw every block again, far ones as placeholders.
    view.setProps({ nodeViews: { ...others, ...own } });
    this.redrawnAll();
  }

  get active(): boolean {
    return this.farOn;
  }

  /**
   * Far blocks hidden or not. With placeholders only a flag: the root's class would restyle
   * every element of the book (a third of a second on 1,000 pages) for rules that are off.
   */
  private setFar(on: boolean) {
    this.farOn = on;
    if (!this.placeholders || !on) this.view.dom.classList.toggle(PAGE_FAR_CLASS, on);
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
    this.view.dom.classList.remove(PAGE_FAR_CLASS, PLACEHOLDERS_CLASS);
  }
}
