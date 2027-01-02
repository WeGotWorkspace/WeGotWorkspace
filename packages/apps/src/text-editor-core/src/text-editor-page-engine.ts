import { Extension, type Editor } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";
import { textEditorScreenScale } from "@/text-editor-core/src/text-editor-fit-scale";
import {
  type PageBox,
  type PageBreak,
  PageFlow,
  type PageBlock,
  type PageBoxAnchor,
  type PageGeometry,
  type ReflowResult,
  contentHeight,
  pageGeometry,
} from "@/text-editor-core/src/text-editor-page-flow";
import {
  type BlockShape,
  BlockShapeCache,
  PAGE_PUSH_ATTR,
  type BlockList,
  viewBlocks,
  measureBlocks,
} from "@/text-editor-core/src/text-editor-page-measure";
import {
  createPageColumnsPlugin,
  pageColumnsKey,
} from "@/text-editor-core/src/text-editor-page-columns";
import { createPageRowsPlugin, pageRowsKey } from "@/text-editor-core/src/text-editor-page-rows";
import { changedBlocks, documentTables } from "@/text-editor-core/src/text-editor-page-tables";
import { renderPageDecorations } from "@/text-editor-core/src/text-editor-page-engine-render";
import {
  createPageNearPlugin,
  createPageVirtualShared,
  PageFarBlocks,
  type PageVirtualShared,
} from "@/text-editor-core/src/text-editor-page-far";
import { PageRefiner } from "@/text-editor-core/src/text-editor-page-estimate";
import { textEditorPageBox, type TextEditorPageSetup } from "@/lib/page-format";

/**
 * Docs page engine (#3308), in place of `tiptap-pagination-plus` with the same page breaks:
 * the document is laid out without pages, measured once into atoms, and the page breaks are
 * worked out in `text-editor-page-flow.ts`. After an edit only the changed top-level blocks
 * are measured again, in one read pass, and placement stops as soon as later blocks start
 * where they did. `text-editor-page-engine-render.ts` draws the breaks as decorations.
 *
 * Table column widths and rows taller than a page come from `page-columns` and `page-rows`;
 * when their decorations change, the blocks holding tables are measured again.
 */

/** Space between two pages on screen, in CSS px, and the 1px border drawn on each side of it. */
export const TEXT_EDITOR_PAGE_GAP_PX = 24;
export const TEXT_EDITOR_PAGE_GAP_BORDERS_PX = 2;

const PAGINATION_CLASS = "rm-with-pagination";
/** Node views that change size on their own (an image loads, fails or is blocked). */
const LATE_SIZE_SELECTOR = ".text-editor-image";
const ENGINE_CLASS = "text-editor-page-engine";
const VIRTUAL_CLASS = "text-editor-page-virtual";
/** Background measuring moves the page count often: the chrome follows once it is still. */
const CHROME_SETTLE_MS = 400;
/** Images are capped below one page of content, as the library does (`- 10`). */
const MAX_CHILD_SLACK_PX = 10;
/** A redraw of more top-level blocks than this shows every block for a moment (far pages). */
const FAR_TOUCH_LIMIT = 300;

export const pageEngineKey = new PluginKey("textEditorPageEngine");
/** The drawn page ends: a decoration set, replaced by the engine and mapped through edits. */
const pageDecorationsKey = new PluginKey<DrawnPages>("textEditorPageEngineDecorations");

/**
 * The drawn page ends. A box, mapped through every edit; the engine swaps the set inside and
 * refreshes the view with `updateState(view.state)`, not with a transaction: a transaction
 * runs every plugin and every editor listener (the Docs UI re-renders on each), and the page
 * ends are not part of the document's history.
 */
type DrawnPages = { set: DecorationSet };

/**
 * An arrow key at the start of a line pushed to the next page. The end of the line before the
 * page end and the start of the pushed line are one document position, drawn on both sides of
 * the page end's float: the browser's step across the float changes nothing, and a key is
 * lost. Step one character instead, as at any line wrap. Shift extends the selection.
 */
function stepOverPageEnd(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  const { state } = view;
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return false;
  if (!event.shiftKey && !selection.empty) return false;
  if (getComputedStyle(view.dom).direction === "rtl") return false;
  const head = selection.head;
  const drawn = pageDecorationsKey.getState(state)?.set;
  const spacer = drawn?.find(head, head, (spec) =>
    String(spec.key ?? "").startsWith("page-spacer"),
  );
  if (!spacer?.length) return false;
  const target = head + (event.key === "ArrowLeft" ? -1 : 1);
  const $head = state.doc.resolve(head);
  if (target < $head.start() || target > $head.end()) return false;
  const next = event.shiftKey
    ? TextSelection.create(state.doc, selection.anchor, target)
    : TextSelection.create(state.doc, target);
  view.dispatch(state.tr.setSelection(next).scrollIntoView());
  return true;
}

type PageEngineConfig = { setup: TextEditorPageSetup; enabled: boolean };

/** What one measuring pass cost, for the bench harness. */
export type PageEngineStats = {
  /**
   * The browser's layout after the edit, forced by the first read. It would run before the
   * next paint anyway; counted apart from the engine's own work.
   */
  layoutMs?: number;
  measureMs: number;
  reflowMs: number;
  measured: number;
  visited: number;
};

/** Read-only view of the engine's current breaks. */
export type PageEngineSnapshot = {
  pageCount: number;
  breaks: () => PageBreak[];
  pagesOf: (block: number) => [number, number];
  /** Top and bottom of a block on the pages, in layout px from the first page's content top. */
  placementOf: (block: number) => { top: number; bottom: number };
  /** The measured block (atoms, height, gap), for tests and the bench. */
  blockOf: (block: number) => PageBlock;
  blockCount: number;
  last: PageEngineStats | null;
};

/** Running totals of the engine's work, for the bench: per key = difference / keys. */
export type PageEngineTotals = {
  layoutMs: number;
  /** Times a redraw found the view between states and waited for it. */
  drawWaits: number;
  measureMs: number;
  reflowMs: number;
  renderMs: number;
  passes: number;
};

type PageEngineStorage = {
  config: PageEngineConfig;
  snapshot: PageEngineSnapshot | null;
  totals: PageEngineTotals;
};

function engineStorage(editor: Editor): PageEngineStorage | undefined {
  return (editor.storage as unknown as Record<string, PageEngineStorage | undefined>)
    .textEditorPageEngine;
}

/**
 * The page for a page setup. Today every side has the same margin and there is no header or
 * footer; per-document margins, headers and footers (spec, "Later") only change this.
 */
export function textEditorPageLayout(setup: TextEditorPageSetup): PageBox {
  const { width, height, margin } = textEditorPageBox(setup);
  return {
    width,
    height,
    margins: { top: margin, right: margin, bottom: margin, left: margin },
    header: 0,
    footer: 0,
  };
}

export function textEditorPageGeometry(setup: TextEditorPageSetup): PageGeometry {
  return pageGeometry(
    textEditorPageLayout(setup),
    TEXT_EDITOR_PAGE_GAP_PX + TEXT_EDITOR_PAGE_GAP_BORDERS_PX,
  );
}

/**
 * The page box on the editor root: the same variables the library sets, which the page view's
 * CSS reads (`text-editor.css`). The class stays only while pages are on.
 */
function pageEngineVars(config: PageEngineConfig): Record<string, string> {
  const box = textEditorPageLayout(config.setup);
  const geometry = textEditorPageGeometry(config.setup);
  // The top padding holds the first header; the bottom one the last footer.
  const vars: Record<string, number> = {
    "--rm-page-width": box.width,
    "--rm-page-height": box.height,
    "--rm-margin-top": box.margins.top + box.header,
    "--rm-margin-bottom": box.margins.bottom + box.footer,
    "--rm-margin-left": box.margins.left,
    "--rm-margin-right": box.margins.right,
    "--rm-max-content-child-height": contentHeight(geometry) - MAX_CHILD_SLACK_PX,
    // The root ends at the last page's bottom: pages × period less one gap.
    "--page-engine-period": geometry.period,
    "--page-engine-gap": TEXT_EDITOR_PAGE_GAP_PX + TEXT_EDITOR_PAGE_GAP_BORDERS_PX,
  };
  return Object.fromEntries(Object.entries(vars).map(([name, px]) => [name, `${px}px`]));
}

/**
 * The root's page classes and variables as view attributes: on the root from its first render,
 * so the book is not restyled whole when the engine starts (a second on 1,000 pages).
 */
export function pageEngineRootAttributes(config: PageEngineConfig): Record<string, string> {
  if (!config.enabled) return {};
  const style = Object.entries(pageEngineVars(config))
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
  return { class: `${PAGINATION_CLASS} ${ENGINE_CLASS}`, style };
}

export function syncPageEngineRoot(dom: HTMLElement, config: PageEngineConfig): void {
  dom.classList.toggle(PAGINATION_CLASS, config.enabled);
  dom.classList.toggle(ENGINE_CLASS, config.enabled);
  // Only what differs: every write to a custom property on the root restyles the whole book.
  for (const [name, value] of Object.entries(pageEngineVars(config))) {
    if (dom.style.getPropertyValue(name) !== value) dom.style.setProperty(name, value);
  }
}

export { changedBlocks };

/**
 * The tables `page-columns` or `page-rows` laid out again, by position: those whose column
 * widths changed (columns are measured a few tables at a time after open), every table when
 * the rows changed, none when neither did.
 */
export function tablesLaidOut(previous: EditorState, next: EditorState): number[] | "all" {
  if (pageRowsKey.getState(previous) !== pageRowsKey.getState(next)) return "all";
  const before = pageColumnsKey.getState(previous);
  const after = pageColumnsKey.getState(next);
  if (before === after) return [];
  const old = new Map((before?.columns ?? []).map((entry) => [entry.pos, entry.widths]));
  const positions = new Set<number>();
  for (const { pos, widths } of after?.columns ?? []) {
    const was = old.get(pos);
    old.delete(pos);
    if (!was || was.length !== widths.length || was.some((w, i) => w !== widths[i])) {
      positions.add(pos);
    }
  }
  // Tables that lost their widths.
  for (const pos of old.keys()) positions.add(pos);
  return [...positions];
}

/** The engine for one editor view: owns the flow, the shape cache and the late-layout hooks. */
class PageEngineView {
  private flow: PageFlow | null = null;
  private readonly cache = new BlockShapeCache();
  private range: Range | null = null;
  private frame: number | null = null;
  private configKey = "";
  private last: PageEngineStats | null = null;
  private resize: ResizeObserver | null = null;
  private width = 0;
  /** Blocks whose decorations must be drawn again, and whether the page chrome must. */
  private pending: { from: number; to: number; chrome: boolean } | null = null;
  private renderQueued = false;
  private drawnPages = 0;
  private drawRetry: ReturnType<typeof setTimeout> | 0 = 0;
  /** Top-level blocks holding an image, with the height they had when last seen. */
  private lateSize: ResizeObserver | null = null;
  private readonly lateHeights = new WeakMap<Element, number>();
  private readonly far: PageFarBlocks;
  private readonly refiner: PageRefiner;
  private estimatedRange: { from: number; to: number } | null = null;
  private chromeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly view: EditorView,
    private readonly storage: PageEngineStorage,
    private readonly shared: PageVirtualShared = createPageVirtualShared(() => true),
  ) {
    // The page variables before the first frame: Tiptap's create event comes a task later.
    syncPageEngineRoot(view.dom, storage.config);
    this.far = new PageFarBlocks(
      view,
      () => (this.storage.config.enabled ? this.flow : null),
      (from, to) => {
        this.queueRender(from, to);
        this.measureEstimated(from, to);
      },
      () => this.afterRedrawAll(),
      shared,
    );
    this.refiner = new PageRefiner({
      view,
      cache: this.cache,
      flow: () => (this.storage.config.enabled ? this.flow : null),
      scale: () => textEditorScreenScale(view.dom) || 1,
      start: () => (this.far.nearRange?.last ?? -1) + 1,
      apply: (from, shapes) => this.applyShapes(from, shapes),
    });
    view.dom.addEventListener("load", this.onLoad, true);
    // A web font loads when text first uses it, often after the first measure: `ready` alone
    // can resolve before that load has started.
    document.fonts?.addEventListener?.("loadingdone", this.onLateLayout);
    void document.fonts?.ready.then(this.onLateLayout);
    // The page width can settle after the first frame (a stylesheet still loading, a pane
    // opening): every line wraps differently then. Height changes are edits and are ignored.
    if (typeof ResizeObserver !== "undefined") {
      this.resize = new ResizeObserver(this.onResize);
      this.resize.observe(view.dom);
      this.lateSize = new ResizeObserver(this.onLateSize);
    }
    this.configKey = this.currentConfigKey();
    this.schedule();
  }

  private currentConfigKey(): string {
    const { setup, enabled } = this.storage.config;
    return JSON.stringify([enabled, setup.format, setup.orientation]);
  }

  private readonly onResize = (entries: ResizeObserverEntry[]) => {
    const width = entries.at(-1)?.contentRect.width ?? 0;
    if (Math.abs(width - this.width) < 0.25) return;
    this.width = width;
    this.onLateLayout();
  };

  /** A block with an image changed height without an edit: measure that block again. */
  private readonly onLateSize = (entries: ResizeObserverEntry[]) => {
    const flow = this.flow;
    const elements = viewBlocks(this.view);
    if (!flow || this.idle()) return;
    const changed: number[] = [];
    for (const entry of entries) {
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      const seen = this.lateHeights.get(entry.target);
      this.lateHeights.set(entry.target, height);
      if (seen != null && Math.abs(seen - height) < 0.25) continue;
      const index = elements.indexOf(entry.target);
      if (index < 0) continue;
      this.cache.delete(this.view.state.doc.child(index));
      changed.push(index);
    }
    if (changed.length) this.remeasure(changed);
  };

  /**
   * Watch the blocks in `[from, to)` that hold a node view able to change size on its own,
   * from the height they were just measured at (layout px, as the observer reports it): the
   * observer's first report can already carry a newer size.
   */
  private watchLateSize(elements: BlockList, from: number, to: number, scale: number) {
    if (!this.lateSize) return;
    for (let i = from; i < to; i++) {
      const el = elements.get(i);
      if (!el) continue;
      if (!el.matches(LATE_SIZE_SELECTOR) && !el.querySelector(LATE_SIZE_SELECTOR)) continue;
      const first = !this.lateHeights.has(el);
      this.lateHeights.set(el, el.getBoundingClientRect().height / scale);
      if (first) this.lateSize.observe(el);
    }
  }

  /**
   * Every block has a new element (far blocks turned into placeholders or back): images were
   * drawn again and may settle at another height, so watch them afresh and measure them again.
   */
  private afterRedrawAll() {
    const flow = this.flow;
    if (!flow) return;
    const elements = viewBlocks(this.view);
    const count = this.view.state.doc.childCount;
    const late: number[] = [];
    for (let i = 0; i < count; i++) {
      const el = elements.get(i);
      if (el && (el.matches(LATE_SIZE_SELECTOR) || el.querySelector(LATE_SIZE_SELECTOR))) {
        this.cache.delete(this.view.state.doc.child(i));
        late.push(i);
      }
    }
    this.watchLateSize(elements, 0, count, textEditorScreenScale(this.view.dom) || 1);
    if (late.length) this.remeasure(late);
  }

  /** The document node a box belongs to: the box itself or the nearest node around it. */
  private readonly anchorOf = (el: Element, blockPos: number): PageBoxAnchor | null => {
    const { view } = this;
    for (let cur: Element | null = el; cur && cur !== view.dom; cur = cur.parentElement) {
      let pos: number;
      try {
        pos = view.posAtDOM(cur, 0);
      } catch {
        continue;
      }
      for (const at of [pos - 1, pos]) {
        if (at < blockPos || view.nodeDOM(at) !== cur) continue;
        const push = parseFloat(cur.getAttribute(PAGE_PUSH_ATTR) ?? "") || 0;
        const margin = parseFloat(getComputedStyle(cur).marginTop) || 0;
        return { offset: at - blockPos, marginTop: margin - push };
      }
    }
    return null;
  };

  /**
   * An image (or other resource) in a block finished loading: measure that block again. A full
   * measure here ran for every image the caret scrolled near, over the whole book (#3308).
   */
  private readonly onLoad = (event: Event) => {
    const flow = this.flow;
    let block = event.target instanceof Element ? event.target : null;
    while (block && block.parentElement !== this.view.dom) block = block.parentElement;
    const index = flow && block && !this.idle() ? viewBlocks(this.view).indexOf(block) : -1;
    if (index < 0) {
      this.onLateLayout();
      return;
    }
    this.cache.delete(this.view.state.doc.child(index));
    this.remeasure([index]);
  };

  private readonly onLateLayout = () => {
    this.cache.invalidate();
    this.schedule();
  };

  /** A full measure in the next frame, once the browser has laid out the change. */
  private schedule() {
    if (this.frame != null) return;
    if (typeof requestAnimationFrame !== "function") return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (!this.view.isDestroyed) this.measureAll();
    });
  }

  /** Draw blocks `[from, to)` again (and the chrome when asked), once the current task is done. */
  private queueRender(from: number, to: number, chrome = false) {
    const pending = this.pending;
    this.pending = pending
      ? {
          from: Math.min(pending.from, from),
          to: Math.max(pending.to, to),
          chrome: pending.chrome || chrome,
        }
      : { from, to, chrome };
    if (this.renderQueued) return;
    this.renderQueued = true;
    // Not inside the view's update: a dispatch there would nest. A microtask still runs before
    // the browser paints, so the key and its page ends show in one frame.
    queueMicrotask(() => {
      this.renderQueued = false;
      if (!this.view.isDestroyed) this.render();
    });
  }

  /** Track the reflow of a flow change for drawing: blocks `[from, to)` and what moved. */
  private queueAfterReflow(from: number, to: number, result: ReflowResult) {
    let first = from;
    let last = to;
    if (result.firstChanged >= 0) {
      first = Math.min(first, result.firstChanged);
      last = Math.max(last, result.lastChanged + 1);
    }
    this.queueRender(first, last, this.flow?.pageCount !== this.drawnPages);
  }

  private render() {
    const t0 = performance.now();
    this.draw();
    this.storage.totals.renderMs += performance.now() - t0;
  }

  private draw() {
    const pending = this.pending;
    this.pending = null;
    const flow = this.flow;
    const current = pageDecorationsKey.getState(this.view.state)?.set ?? DecorationSet.empty;
    if (!flow) {
      this.drawnPages = 0;
      this.view.dom.style.minHeight = "";
      if (current !== DecorationSet.empty) this.dispatchDecorations(DecorationSet.empty);
      return;
    }
    const { doc } = this.view.state;
    if (!pending) return;
    const elements = viewBlocks(this.view);
    const complete = (from: number, to: number) => {
      for (let i = from; i < to; i++) if (!elements.get(i)) return false;
      return true;
    };
    if (
      flow.blockCount !== doc.childCount ||
      !complete(pending.from, Math.min(pending.to, doc.childCount))
    ) {
      // The view is between states (its DOM or the flow lags the document): keep what is to
      // be drawn and try again next frame, or those blocks would keep stale page ends.
      this.pending = pending;
      this.storage.totals.drawWaits += 1;
      if (!this.drawRetry) {
        this.drawRetry = setTimeout(() => {
          this.drawRetry = 0;
          if (!this.view.isDestroyed && this.pending) this.render();
        }, 50);
      }
      return;
    }
    const drawFrom = pending.from;
    const drawTo = Math.min(pending.to, doc.childCount);
    // A redraw of many blocks (an edit near the start of a long book): render everything for a
    // moment rather than show each changed block on its own.
    const virtual = this.far.virtual;
    if (!virtual && this.far.active && drawTo - drawFrom > FAR_TOUCH_LIMIT) this.far.showAll();
    const spacersBefore =
      this.far.active && !virtual ? PageFarBlocks.spacers(elements, drawFrom, drawTo) : null;
    this.range ??= document.createRange();
    const layout = textEditorPageLayout(this.storage.config.setup);
    const next = renderPageDecorations(
      current,
      {
        view: this.view,
        flow,
        geometry: textEditorPageGeometry(this.storage.config.setup),
        elements,
        scale: textEditorScreenScale(this.view.dom),
        bodyTop: layout.margins.top + layout.header,
        range: this.range,
      },
      pending.from,
      Math.min(pending.to, doc.childCount),
      pending.chrome || flow.pageCount !== this.drawnPages,
    );
    this.drawnPages = flow.pageCount;
    // The last page's bottom edge: an inline height, not a custom property (one on the root
    // restyles every element of the book).
    const { period } = textEditorPageGeometry(this.storage.config.setup);
    const gap = TEXT_EDITOR_PAGE_GAP_PX + TEXT_EDITOR_PAGE_GAP_BORDERS_PX;
    const minHeight = `${Math.max(1, flow.pageCount) * period - gap}px`;
    if (this.view.dom.style.minHeight !== minHeight) this.view.dom.style.minHeight = minHeight;
    if (next !== current) this.dispatchDecorations(next);
    if (virtual) this.far.resizeVirtual(viewBlocks(this.view), drawFrom, drawTo);
    if (spacersBefore) {
      const after = PageFarBlocks.spacers(viewBlocks(this.view), drawFrom, drawTo);
      this.far.touch(PageFarBlocks.spacersChanged(spacersBefore, after));
    }
    this.far.later();
  }

  private dispatchDecorations(set: DecorationSet) {
    const drawn = pageDecorationsKey.getState(this.view.state);
    if (!drawn) return;
    drawn.set = set;
    this.view.updateState(this.view.state);
  }

  /** Keep what a pass cost, and add it to the running totals. */
  private record(stats: PageEngineStats) {
    this.last = stats;
    const totals = this.storage.totals;
    totals.layoutMs += stats.layoutMs ?? 0;
    totals.measureMs += stats.measureMs;
    totals.reflowMs += stats.reflowMs;
    totals.passes += 1;
  }

  private publish() {
    const flow = this.flow;
    this.storage.snapshot = flow
      ? {
          pageCount: flow.pageCount,
          breaks: () => flow.breaks(),
          pagesOf: (block) => flow.pagesOf(block),
          placementOf: (block) => {
            const { top, bottom } = flow.placement(block);
            return { top, bottom };
          },
          blockOf: (block) => flow.block(block),
          blockCount: flow.blockCount,
          last: this.last,
        }
      : null;
  }

  /** Nothing to lay out: pages off, or a hidden pane with no width. */
  /**
   * Off, hidden, or not yet at page width: nothing to measure. On open the root can be laid out
   * narrower for a moment (the sheet's width applies a frame later); a measure then would be
   * thrown away, and on a long book it costs a second. The width observer measures once the
   * root is at page width.
   */
  private idle(): boolean {
    if (!this.storage.config.enabled) return true;
    const width = this.view.dom.getBoundingClientRect().width;
    if (!(width > 0)) return true;
    const layoutWidth = width / textEditorScreenScale(this.view.dom);
    return Math.abs(layoutWidth - textEditorPageLayout(this.storage.config.setup).width) > 1;
  }

  private measureRange(from: number, to: number) {
    const elements = viewBlocks(this.view);
    this.range ??= document.createRange();
    const target = {
      root: this.view.dom,
      doc: this.view.state.doc,
      scale: textEditorScreenScale(this.view.dom),
      anchor: this.anchorOf,
      estimate: (node: PmNode) => this.shared.estimator.estimate(node),
      learn: (node: PmNode, shape: BlockShape) => this.shared.estimator.learn(node, shape),
    };
    const blocks = measureBlocks(target, elements, from, to, this.cache, this.range);
    if (blocks) this.watchLateSize(elements, from, to, target.scale);
    return blocks;
  }

  measureAll() {
    // The width this measure lays out at: the observer's first report comes after the first
    // layout of a long book, and at this same width it must not measure the book again.
    this.width = contentWidth(this.view.dom);
    // Every block rendered (a hidden block cannot be measured), unless far blocks are
    // placeholders: those take their cached or estimated shape, measured later offscreen.
    if (!this.far.placeholders) this.far.showAll();
    if (this.idle()) {
      this.flow = null;
      this.publish();
      this.queueRender(0, 0, true);
      return;
    }
    const t0 = performance.now();
    const blocks = this.measureRange(0, this.view.state.doc.childCount);
    if (!blocks) return;
    const t1 = performance.now();
    this.flow = new PageFlow(textEditorPageGeometry(this.storage.config.setup));
    const result = this.flow.setBlocks(blocks);
    this.record({
      measureMs: t1 - t0,
      reflowMs: performance.now() - t1,
      measured: blocks.length,
      visited: result.visited,
    });
    this.publish();
    // Far blocks become placeholders before the page ends are drawn: drawing them on every
    // block rendered made the browser lay out the whole book again (seconds on open).
    this.far.syncNow();
    this.queueRender(0, blocks.length, true);
    this.refiner.kick();
  }

  /** Blocks in `[from, to)` drawn for real that only had an estimate: measure them, soon. */
  private measureEstimated(from: number, to: number) {
    const range = this.estimatedRange;
    this.estimatedRange = range
      ? { from: Math.min(range.from, from), to: Math.max(range.to, to) }
      : { from, to };
    if (range) return;
    queueMicrotask(() => {
      const next = this.estimatedRange;
      this.estimatedRange = null;
      if (!next || !this.flow || this.view.isDestroyed) return;
      const { doc } = this.view.state;
      const elements = viewBlocks(this.view);
      const list: number[] = [];
      for (let i = next.from; i < Math.min(next.to, doc.childCount); i++) {
        const el = elements.get(i);
        if (el && !el.classList.contains(VIRTUAL_CLASS) && !this.cache.get(doc.child(i)))
          list.push(i);
      }
      if (list.length) this.remeasure(list);
    });
  }

  /** Shapes measured offscreen for blocks `[from, …)`: placeholders take them, pages follow. */
  private applyShapes(from: number, shapes: readonly (BlockShape | null)[]) {
    const flow = this.flow;
    if (!flow || from + shapes.length > flow.blockCount) return;
    const blocks = shapes.map((shape, k) =>
      shape ? { ...shape, gapBefore: flow.block(from + k).gapBefore } : flow.block(from + k),
    );
    const result = flow.replace(from, shapes.length, blocks);
    this.publish();
    if (result.firstChanged >= 0)
      this.far.resizeVirtual(viewBlocks(this.view), result.firstChanged, result.lastChanged + 1);
    // Page ends are drawn only near the viewport, when something there moved; the chrome (a
    // box per page) once the page count has been still for a moment.
    const near = this.far.nearRange;
    if (near && result.firstChanged >= 0 && result.firstChanged <= near.last)
      this.queueRender(Math.max(near.first, result.firstChanged), near.last + 1);
    if (flow.pageCount !== this.drawnPages) {
      clearTimeout(this.chromeTimer);
      this.chromeTimer = setTimeout(() => {
        if (!this.view.isDestroyed) this.queueRender(0, 0, true);
      }, CHROME_SETTLE_MS);
    }
  }

  update(previous: EditorState) {
    // Our own redraw (`updateState` with the same state): nothing to measure.
    if (previous === this.view.state) return;

    const key = this.currentConfigKey();
    if (key !== this.configKey) {
      this.configKey = key;
      this.cache.invalidate();
      this.measureAll();
      return;
    }
    if (!this.storage.config.enabled) return;
    const { doc } = this.view.state;
    if (doc === previous.doc) {
      if (this.flow) this.measureTables(tablesLaidOut(previous, this.view.state));
      return;
    }
    if (!this.flow || this.flow.blockCount !== previous.doc.childCount) {
      this.measureAll();
      return;
    }
    const changed = changedBlocks(previous.doc, doc);
    if (!changed) return;
    const tl = performance.now();
    // The first layout read after the edit: the browser lays out the document now.
    void this.view.dom.offsetHeight;
    const layoutMs = performance.now() - tl;
    if (this.idle()) return;
    // The block after the change is read too: its gap to the block before may have changed.
    const extra = changed.to < doc.childCount ? 1 : 0;
    const t0 = performance.now();
    const blocks = this.measureRange(changed.from, changed.to + extra);
    if (!blocks) {
      this.flow = null;
      this.publish();
      this.queueRender(0, 0, true);
      return;
    }
    const t1 = performance.now();
    const result = this.flow.replace(changed.from, changed.oldTo - changed.from + extra, blocks);
    this.record({
      layoutMs,
      measureMs: t1 - t0,
      reflowMs: performance.now() - t1,
      measured: blocks.length,
      visited: result.visited,
    });
    this.publish();
    this.queueAfterReflow(changed.from, changed.to + extra, result);
  }

  /** Column widths or stacked rows changed: measure the blocks that hold tables again. */
  private measureTables(tables: number[] | "all") {
    const flow = this.flow;
    if (!flow || this.idle() || tables.length === 0) return;
    const { doc } = this.view.state;
    const positions = tables === "all" ? documentTables(doc).map(({ pos }) => pos) : tables;
    this.remeasure(positions.map((pos) => doc.resolve(pos).index(0)));
  }

  /** Measure the given top-level blocks again, each with the block after it (its gap may have changed). */
  private remeasure(indexes: readonly number[]) {
    const flow = this.flow;
    if (!flow) return;
    const count = this.view.state.doc.childCount;
    const stats: PageEngineStats = { measureMs: 0, reflowMs: 0, measured: 0, visited: 0 };
    // A placeholder (a far block) has nothing to measure: it keeps the block it was measured
    // as, and is measured when it is drawn again.
    const elements = viewBlocks(this.view);
    const placeholder = (i: number) => elements.get(i)?.classList.contains(VIRTUAL_CLASS) === true;
    for (const index of [...new Set(indexes)].sort((a, b) => a - b)) {
      if (placeholder(index)) continue;
      const to = Math.min(index + (placeholder(index + 1) ? 1 : 2), count);
      const t0 = performance.now();
      const blocks = this.measureRange(index, to);
      if (!blocks) return;
      const t1 = performance.now();
      const result = flow.replace(index, to - index, blocks);
      this.queueAfterReflow(index, to, result);
      stats.measureMs += t1 - t0;
      stats.reflowMs += performance.now() - t1;
      stats.measured += blocks.length;
      stats.visited += result.visited;
    }
    this.record(stats);
    this.publish();
  }

  destroy() {
    this.view.dom.removeEventListener("load", this.onLoad, true);
    document.fonts?.removeEventListener?.("loadingdone", this.onLateLayout);
    this.resize?.disconnect();
    this.lateSize?.disconnect();
    this.far.destroy();
    this.refiner.destroy();
    clearTimeout(this.chromeTimer);
    if (this.frame != null) cancelAnimationFrame(this.frame);
    if (this.drawRetry) clearTimeout(this.drawRetry);
    this.storage.snapshot = null;
  }
}

export const TextEditorPageEngine = Extension.create<PageEngineConfig, PageEngineStorage>({
  name: "textEditorPageEngine",

  addOptions() {
    return { setup: { format: "a4", orientation: "portrait", layout: "pages" }, enabled: false };
  },

  addStorage() {
    return {
      config: { setup: this.options.setup, enabled: this.options.enabled },
      snapshot: null,
      totals: { layoutMs: 0, drawWaits: 0, measureMs: 0, reflowMs: 0, renderMs: 0, passes: 0 },
    };
  },

  onCreate() {
    syncPageEngineRoot(this.editor.view.dom, this.storage.config);
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    const isEnabled = () => storage.config.enabled;
    const shared = createPageVirtualShared(isEnabled);
    return [
      createPageColumnsPlugin({ isEnabled }),
      createPageRowsPlugin({
        isEnabled,
        contentHeight: () => contentHeight(textEditorPageGeometry(storage.config.setup)),
      }),
      new Plugin<DrawnPages>({
        key: pageDecorationsKey,
        state: {
          init: () => ({ set: DecorationSet.empty }),
          apply: (tr, drawn) =>
            tr.docChanged ? { set: drawn.set.map(tr.mapping, tr.doc) } : drawn,
        },
        props: {
          decorations: (state) => pageDecorationsKey.getState(state)?.set,
          handleKeyDown: (view, event) => stepOverPageEnd(view, event),
        },
      }),
      createPageNearPlugin(shared),
      new Plugin({
        key: pageEngineKey,
        props: { attributes: () => pageEngineRootAttributes(storage.config) },
        view: (view) => {
          const engine = new PageEngineView(view, storage, shared);
          return {
            update: (_view, previous) => engine.update(previous),
            destroy: () => engine.destroy(),
          };
        },
      }),
    ];
  },
});

export function createTextEditorPageEngine(setup: TextEditorPageSetup, enabled: boolean) {
  return TextEditorPageEngine.configure({ setup, enabled });
}

/** Push a new page setup or pages on/off into a live editor. */
export function applyTextEditorPageEngineSetup(
  editor: Editor,
  setup: TextEditorPageSetup,
  enabled: boolean,
): void {
  const storage = engineStorage(editor);
  if (!storage || !editor.isInitialized || editor.isDestroyed) return;
  storage.config = { setup, enabled };
  syncPageEngineRoot(editor.view.dom, storage.config);
  // An empty transaction lets the plugin view see the new configuration.
  editor.view.dispatch(editor.state.tr.setMeta(pageEngineKey, true).setMeta("addToHistory", false));
}

/** The engine's current breaks, or null (no pages, pages off, or not measured yet). */
export function textEditorPageEngineSnapshot(editor: Editor): PageEngineSnapshot | null {
  return engineStorage(editor)?.snapshot ?? null;
}

/** The content-box width, as a ResizeObserver reports it (`contentRect.width`). */
function contentWidth(el: HTMLElement): number {
  if (typeof getComputedStyle !== "function") return 0;
  const style = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  return (
    el.getBoundingClientRect().width -
    px(style.paddingLeft) -
    px(style.paddingRight) -
    px(style.borderLeftWidth) -
    px(style.borderRightWidth)
  );
}
