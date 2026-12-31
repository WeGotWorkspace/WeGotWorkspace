import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { textEditorScreenScale } from "@/text-editor-core/src/text-editor-fit-scale";
import type { PageFlow } from "@/text-editor-core/src/text-editor-page-flow";

/**
 * Far pages (#3308): text blocks a few screens away from the viewport get
 * `content-visibility: hidden` with the height they were last seen at, so the browser skips
 * their layout, paint and selection work on every key. On a 1,000-page book that work is most
 * of what the browser does per key.
 *
 * The page engine already knows where every block sits, so the browser does not have to watch
 * the blocks itself (`content-visibility: auto` costs an intersection check per block per frame).
 *
 * Only blocks whose size cannot change while hidden are hidden: a text block on one page, with
 * no image. A text block keeps its children's margins inside it, so hiding it moves nothing.
 * Blocks that hold other blocks (lists, quotes, tables) stay as they are: a child's margin can
 * reach past them, and a hidden box would keep it in.
 *
 * A transaction shows every block it touches again before the view draws it, so the engine
 * always measures a rendered block. A full measure (font, width, page setup) shows every block
 * first.
 */

const FAR_ATTR = "data-page-far";
/** Shown within this many screens of the viewport; hidden past `HIDE_SCREENS`. */
const SHOW_SCREENS = 2;
const HIDE_SCREENS = 4;
const SKIP_SELECTOR = ".text-editor-image, img, iframe, video";

type FarState = { set: DecorationSet };

export const pageFarKey = new PluginKey<FarState>("textEditorPageFar");

function farDecoration(from: number, to: number, contentHeight: number): Decoration {
  return Decoration.node(
    from,
    to,
    {
      [FAR_ATTR]: "",
      style: `content-visibility:hidden;contain-intrinsic-block-size:${contentHeight.toFixed(3)}px`,
    },
    { pageFar: contentHeight },
  );
}

/** Drop the decorations of every top-level block a transaction touched; map the rest. */
function applyFar(tr: Transaction, state: FarState): FarState {
  if (!tr.docChanged || state.set === DecorationSet.empty) return state;
  let set = state.set.map(tr.mapping, tr.doc);
  const touched: Decoration[] = [];
  tr.mapping.maps.forEach((map, index) => {
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      // Positions after this step: map them through the later steps.
      const rest = tr.mapping.slice(index + 1);
      const from = rest.map(newStart, -1);
      const to = rest.map(newEnd, 1);
      touched.push(...set.find(Math.max(0, from - 1), Math.min(tr.doc.content.size, to + 1)));
    });
  });
  if (touched.length) set = set.remove(touched);
  return { set };
}

export function createPageFarPlugin(): Plugin<FarState> {
  return new Plugin<FarState>({
    key: pageFarKey,
    state: { init: () => ({ set: DecorationSet.empty }), apply: applyFar },
    props: { decorations: (state) => pageFarKey.getState(state)?.set },
  });
}

function farSet(state: EditorState): DecorationSet {
  return pageFarKey.getState(state)?.set ?? DecorationSet.empty;
}

/**
 * Hidden blocks by top-level index, read from the decorations (which follow every edit), and
 * every block's start position. One walk over the top level: no `resolve` per decoration.
 */
function hiddenIndexes(state: EditorState): { hidden: Map<number, Decoration>; offsets: number[] } {
  const byPos = new Map<number, Decoration>();
  for (const deco of farSet(state).find()) byPos.set(deco.from, deco);
  const hidden = new Map<number, Decoration>();
  const offsets: number[] = [];
  let pos = 0;
  state.doc.forEach((node, offset, index) => {
    pos = offset;
    offsets.push(pos);
    const deco = byPos.get(pos);
    if (deco) hidden.set(index, deco);
  });
  return { hidden, offsets };
}

export class PageFarBlocks {
  private frame: number | null = null;
  private enabled = true;

  constructor(
    private readonly view: EditorView,
    private readonly flow: () => PageFlow | null,
    private readonly elements: () => { get(index: number): Element | null | undefined },
  ) {
    // Prototype switch for measuring: localStorage `wgw.pageFar` = "0" turns it off.
    try {
      this.enabled = globalThis.localStorage?.getItem("wgw.pageFar") !== "0";
    } catch {
      // Storage can be blocked; keep it on.
    }
    document.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    window.addEventListener("resize", this.onScroll, { passive: true });
    window.addEventListener("beforeprint", this.onBeforePrint);
    window.addEventListener("afterprint", this.onAfterPrint);
  }

  private readonly onScroll = () => {
    if (this.frame != null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (!this.view.isDestroyed) this.sync();
    });
  };

  private readonly onBeforePrint = () => {
    this.enabled = false;
    this.clear();
  };

  private readonly onAfterPrint = () => {
    this.enabled = true;
    this.later();
  };

  /** Sync in the next frame (after an edit or a redraw: the layout has settled by then). */
  later() {
    this.onScroll();
  }

  get hasHidden(): boolean {
    const set = farSet(this.view.state);
    return set !== DecorationSet.empty && set.find().length > 0;
  }

  /** Show every block again (before a full measure, or to print). */
  clear() {
    const far = pageFarKey.getState(this.view.state);
    if (!far || far.set === DecorationSet.empty) return;
    this.dispatch(DecorationSet.empty);
  }

  /** Hide the far blocks and show the near ones, from the flow and the viewport. */
  sync() {
    const flow = this.flow();
    const { view } = this;
    if (!flow || flow.blockCount !== view.state.doc.childCount) return;
    if (!this.enabled) {
      this.clear();
      return;
    }
    const scale = textEditorScreenScale(view.dom) || 1;
    const rootTop = view.dom.getBoundingClientRect().top;
    const screen = window.innerHeight / scale;
    const top = -rootTop / scale;
    const bottom = top + screen;
    const { doc, selection } = view.state;
    const selFrom = doc.resolve(selection.from).index(0);
    const selTo = doc.resolve(selection.to).index(0);
    const { hidden: current, offsets } = hiddenIndexes(view.state);

    const show: Decoration[] = [];
    const hide: number[] = [];
    for (let i = 0; i < flow.blockCount; i++) {
      const placed = flow.placement(i);
      const near =
        placed.bottom > top - SHOW_SCREENS * screen && placed.top < bottom + SHOW_SCREENS * screen;
      const far =
        placed.bottom < top - HIDE_SCREENS * screen || placed.top > bottom + HIDE_SCREENS * screen;
      const deco = current.get(i);
      const keep = i >= selFrom && i <= selTo;
      if (deco) {
        const [first, last] = flow.pagesOf(i);
        if (near || keep || first !== last) show.push(deco);
      } else if (far && !keep) {
        hide.push(i);
      }
    }
    if (!show.length && !hide.length) return;

    // Read every height first (one layout), then write once.
    const added: Decoration[] = [];
    const elements = this.elements();
    for (const index of hide) {
      const node = doc.child(index);
      if (!node.isTextblock) continue;
      const [first, last] = flow.pagesOf(index);
      if (first !== last) continue;
      const el = elements.get(index);
      if (!(el instanceof HTMLElement) || el.hasAttribute(FAR_ATTR)) continue;
      if (el.querySelector(SKIP_SELECTOR)) continue;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect().height / scale;
      const edges =
        (parseFloat(style.paddingTop) || 0) +
        (parseFloat(style.paddingBottom) || 0) +
        (parseFloat(style.borderTopWidth) || 0) +
        (parseFloat(style.borderBottomWidth) || 0);
      const height = box - edges;
      if (!(height > 0)) continue;
      added.push(farDecoration(offsets[index]!, offsets[index]! + node.nodeSize, height));
    }
    let set = farSet(view.state);
    if (show.length) set = set.remove(show);
    if (added.length) set = set.add(doc, added);
    if (set !== farSet(view.state)) this.dispatch(set);
  }

  private dispatch(set: DecorationSet) {
    const far = pageFarKey.getState(this.view.state);
    if (!far) return;
    // The same box trick as the page decorations: no transaction, no history, no collab step.
    (far as { set: DecorationSet }).set = set;
    this.view.updateState(this.view.state);
  }

  destroy() {
    document.removeEventListener("scroll", this.onScroll, { capture: true });
    window.removeEventListener("resize", this.onScroll);
    window.removeEventListener("beforeprint", this.onBeforePrint);
    window.removeEventListener("afterprint", this.onAfterPrint);
    if (this.frame != null) cancelAnimationFrame(this.frame);
  }
}
