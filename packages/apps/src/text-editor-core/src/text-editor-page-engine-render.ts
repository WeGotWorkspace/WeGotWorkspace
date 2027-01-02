import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { PageFlow, PageGeometry } from "@/text-editor-core/src/text-editor-page-flow";
import {
  type BlockList,
  PAGE_PAD_ATTR,
  PAGE_PULL_ATTR,
  PAGE_PUSH_ATTR,
  PAGE_SPACER_ATTR,
  PAGE_VIRTUAL_CLASS,
  PAGE_WIDGET_ATTR,
  plainY,
  spacersIn,
} from "@/text-editor-core/src/text-editor-page-measure";

/**
 * Docs page engine (#3308): draw the breaks with decorations. The document, Markdown, Yjs and
 * undo never see them.
 *
 * - A line moved to the next page gets a float before it, as tall as the move: the old
 *   engine's page floats did the same, so the line before stays an ordinary wrapped line
 *   (justified text keeps its justification).
 * - A box moved to the next page (a table row, an image, an empty paragraph) gets a top margin.
 * - A forced break gets its fill and pull (`--page-break-fill`, `--page-break-pull`) from the placement.
 * - The page ends (bottom margin, gap, next top margin) are drawn by one widget holding an
 *   absolutely positioned element per page end, with the old engine's classes, so the page
 *   view's styles draw them the same. They take no part in the layout.
 */

const CHROME_CLASS = "text-editor-page-chrome";
const SPACER_CLASS = "text-editor-page-spacer";

/** A forced break's values: two decimals, as the old engine wrote them. */
function px(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

/**
 * A push, at full precision: the browser lays out in 1/64 px, and rounding each spacer would
 * add up to half a pixel over a hundred pages.
 */
function exact(value: number): string {
  return `${+value.toFixed(6)}px`;
}

function styleNumber(value: string): number {
  return parseFloat(value) || 0;
}

/** An element's top margin without the push the engine drew on it. */
function ownMarginTop(el: Element): number {
  const push = styleNumber(el.getAttribute(PAGE_PUSH_ATTR) ?? "");
  return styleNumber(getComputedStyle(el).marginTop) - push;
}

/** The first child that takes part in the block flow (no spacer, float or positioned box). */
function firstInFlowChild(parent: Element): Element | null {
  for (const child of Array.from(parent.children)) {
    if (child.hasAttribute(PAGE_WIDGET_ATTR)) continue;
    const style = getComputedStyle(child);
    if (style.display === "none" || style.float !== "none") continue;
    if (style.position === "absolute" || style.position === "fixed") continue;
    return child;
  }
  return null;
}

/** A box whose children's margins stay inside it. */
function keepsMargins(style: CSSStyleDeclaration): boolean {
  if (!/^(block|list-item)$/.test(style.display)) return true;
  if (style.overflowX !== "visible" || style.overflowY !== "visible") return true;
  return styleNumber(style.paddingTop) > 0 || styleNumber(style.borderTopWidth) > 0;
}

/**
 * How a top margin on `box` would come out: margins of a first child collapse with its
 * parent's, up to a parent that keeps them. `margin` is the collapsed margin without a push;
 * `reachesBlock` when it would collapse into the top-level block, which must not move (the old
 * engine moved the box inside it, not the block).
 */
function marginChain(box: Element, block: Element): { margin: number; reachesBlock: boolean } {
  let margin = ownMarginTop(box);
  let cur = box;
  while (cur !== block) {
    const parent = cur.parentElement;
    if (!parent || firstInFlowChild(parent) !== cur) return { margin, reachesBlock: false };
    if (parent === block) {
      return keepsMargins(getComputedStyle(block))
        ? { margin, reachesBlock: false }
        : { margin, reachesBlock: true };
    }
    if (keepsMargins(getComputedStyle(parent))) return { margin, reachesBlock: false };
    margin = Math.max(margin, ownMarginTop(parent));
    cur = parent;
  }
  return { margin, reachesBlock: true };
}

/** The first band (page end) that contains `y`, as its top; null when `y` is on a page. */
function bandAround(geometry: PageGeometry, y: number): number | null {
  const { firstBandTop, period, bandHeight } = geometry;
  if (y < firstBandTop - 0.5) return null;
  const k = Math.floor((y - firstBandTop + 0.5) / period);
  const top = firstBandTop + k * period;
  return y < top + bandHeight ? top : null;
}

/**
 * The document position where the line starting at `lineTop` (plain-flow layout px from the
 * block's top) begins: the first character whose box is below that line top. Reads the live
 * text with the spacers taken out, so it works with page ends drawn or not, and off screen.
 */
export function lineStartPos(
  view: EditorView,
  block: Element,
  lineTop: number,
  scale: number,
  range: Range,
): number | null {
  const top = block.getBoundingClientRect().top;
  const spacers = spacersIn(block, top, scale);
  const below = (rect: DOMRect) =>
    rect.height > 0 &&
    plainY(spacers, top, scale, (rect.top + rect.bottom) / 2, rect.top) > lineTop;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (text.length === 0 || text.parentElement?.closest(`[${PAGE_WIDGET_ATTR}]`)) continue;
    range.selectNodeContents(text);
    const rects = range.getClientRects();
    const last = rects[rects.length - 1];
    if (!last || !below(last)) continue;
    // The first character of this text node below the line top.
    let lo = 0;
    let hi = text.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      range.setStart(text, mid);
      range.setEnd(text, mid + 1);
      if (below(range.getBoundingClientRect())) hi = mid;
      else lo = mid + 1;
    }
    try {
      return view.posAtDOM(text, lo);
    } catch {
      return null;
    }
  }
  return null;
}

/** A node decoration that knows what it draws, so an unchanged one is not drawn again. */
function nodeDecoration(from: number, to: number, attrs: Record<string, string>): Decoration {
  return Decoration.node(from, to, attrs, { pageSignature: JSON.stringify(attrs) });
}

/** What a decoration draws where: equal signatures draw the same thing. */
function signature(deco: Decoration): string {
  const spec = deco.spec as { key?: string; pageSignature?: string };
  return `${deco.from}:${deco.to}:${spec.key ?? spec.pageSignature ?? ""}`;
}

function sameDecorations(a: readonly Decoration[], b: readonly Decoration[]): boolean {
  if (a.length !== b.length) return false;
  const left = a.map(signature).sort();
  const right = b.map(signature).sort();
  return left.every((sig, i) => sig === right[i]);
}

function spacerWidget(height: number): HTMLElement {
  const el = document.createElement("span");
  el.className = SPACER_CLASS;
  el.setAttribute(PAGE_SPACER_ATTR, "");
  el.setAttribute(PAGE_WIDGET_ATTR, "");
  el.contentEditable = "false";
  el.style.height = exact(height);
  return el;
}

/** One page end with the old engine's structure: footer, gap, header (the last: footer only). */
function pageEnd(top: number, last: boolean): HTMLElement {
  const end = document.createElement("div");
  end.className = "rm-page-break";
  end.style.top = px(top);
  const breaker = document.createElement("div");
  breaker.className = "breaker";
  const footer = document.createElement("div");
  footer.className = "rm-page-footer";
  breaker.append(footer);
  if (!last) {
    const gap = document.createElement("div");
    gap.className = "rm-pagination-gap";
    const header = document.createElement("div");
    header.className = "rm-page-header";
    breaker.append(gap, header);
  }
  end.append(breaker);
  return end;
}

/** Up to this many pages, every page end is drawn; a longer book draws those near the viewport. */
const CHROME_ALL_PAGES = 40;
/** Page ends drawn around the window the engine last reported. */
const CHROME_MARGIN_PAGES = 3;

type ChromeState = {
  geometry: PageGeometry;
  pageCount: number;
  bodyTop: number;
  first: number;
  last: number;
};
const chromeStates = new WeakMap<HTMLElement, ChromeState>();
/** Per editor root: the window (root px) the page ends are drawn for. */
const chromeWindows = new WeakMap<HTMLElement, { top: number; bottom: number }>();

function pageRange(state: ChromeState, window: { top: number; bottom: number } | undefined) {
  const { geometry, pageCount, bodyTop } = state;
  if (pageCount <= CHROME_ALL_PAGES) return { first: 0, last: pageCount - 1 };
  const at = (y: number) => Math.floor((y - bodyTop - geometry.firstBandTop) / geometry.period);
  const top = window?.top ?? 0;
  const bottom = window?.bottom ?? top + 4 * geometry.period;
  return {
    first: Math.max(0, at(top) - CHROME_MARGIN_PAGES),
    last: Math.min(pageCount - 1, at(bottom) + 1 + CHROME_MARGIN_PAGES),
  };
}

function fillChrome(el: HTMLElement, state: ChromeState, first: number, last: number) {
  const { geometry, pageCount, bodyTop } = state;
  const ends: HTMLElement[] = [];
  for (let page = first; page <= last; page++) {
    const top = bodyTop + geometry.firstBandTop + page * geometry.period;
    ends.push(pageEnd(top, page === pageCount - 1));
  }
  el.replaceChildren(...ends);
  state.first = first;
  state.last = last;
}

/**
 * The page ends of `pageCount` pages, in root px (from the root's padding box top). `bodyTop`
 * is where the first page's body starts. A long book draws only the pages near the viewport
 * (thousands of page ends cost the browser most of a second whenever they were drawn again);
 * {@link showPageChrome} moves them along.
 */
function chromeWidget(
  root: HTMLElement,
  geometry: PageGeometry,
  pageCount: number,
  bodyTop: number,
): HTMLElement {
  const el = document.createElement("div");
  el.className = `rm-pages-wrapper ${CHROME_CLASS}`;
  el.setAttribute(PAGE_WIDGET_ATTR, "");
  el.contentEditable = "false";
  const state: ChromeState = { geometry, pageCount, bodyTop, first: 0, last: -1 };
  chromeStates.set(el, state);
  const { first, last } = pageRange(state, chromeWindows.get(root));
  fillChrome(el, state, first, last);
  return el;
}

/** The viewport moved (root px, near window included): draw the page ends around it. */
export function showPageChrome(root: HTMLElement, top: number, bottom: number): void {
  chromeWindows.set(root, { top, bottom });
  const el = root.querySelector(`:scope > .${CHROME_CLASS}`);
  const state = el instanceof HTMLElement ? chromeStates.get(el) : undefined;
  if (!el || !state || state.pageCount <= CHROME_ALL_PAGES) return;
  const { first, last } = pageRange(state, { top, bottom });
  // Still inside what is drawn, with a page to spare on both sides: nothing to do.
  if (first >= state.first && last <= state.last && first - state.first < 2 * CHROME_MARGIN_PAGES)
    return;
  fillChrome(el as HTMLElement, state, first, last);
}

/** Decorations of top-level block `index` (at `pos`), from its placement. */
function blockDecorations(
  view: EditorView,
  flow: PageFlow,
  geometry: PageGeometry,
  index: number,
  pos: number,
  node: ProseMirrorNode,
  element: Element | undefined,
  scale: number,
  range: Range,
): Decoration[] {
  const block = flow.block(index);
  const placed = flow.placement(index);
  const out: Decoration[] = [];
  if (block.forcedBreak) {
    const pull = Math.max(0, block.gapBefore);
    const band = bandAround(geometry, placed.top);
    const shift = band == null ? 0 : band + geometry.bandHeight - placed.top;
    out.push(
      nodeDecoration(pos, pos + node.nodeSize, {
        style: `--page-break-fill: ${px(Math.max(0, placed.bottom - placed.top))}; --page-break-pull: ${px(pull)}; --page-break-label-shift: ${px(shift)}`,
        [PAGE_PULL_ATTR]: String(pull),
      }),
    );
    return out;
  }
  // Pushes drawn on a node, summed per node (one margin each), and on the block's top padding.
  const margins = new Map<number, { margin: number; push: number }>();
  let padding = 0;
  // The margins inside the block that collapsed through its top: padding stops that.
  let innerMargin = 0;
  for (const { atom, push } of placed.pushes) {
    const anchor = block.anchors?.[atom];
    if (anchor) {
      const at = pos + anchor.offset;
      let base = anchor.marginTop;
      if (anchor.offset === 0) {
        // The block itself: its margin replaces the gap before it (margins collapse into one).
        base = block.gapBefore;
      } else {
        const box = view.nodeDOM(at);
        if (element && box instanceof Element) {
          const chain = marginChain(box, element);
          if (chain.reachesBlock) {
            // A box at the block's top edge: the block stays, its content moves down.
            if (padding === 0) innerMargin = chain.margin;
            padding += push;
            continue;
          }
          base = chain.margin;
        }
      }
      const entry = margins.get(at) ?? { margin: base, push: 0 };
      entry.margin += push;
      entry.push += push;
      margins.set(at, entry);
      continue;
    }
    // A placeholder has no lines to draw on: it draws them when it comes near.
    if (!element || element.classList.contains(PAGE_VIRTUAL_CLASS)) continue;
    const lineTop = block.atoms[atom]?.top;
    if (lineTop == null) continue;
    const start = lineStartPos(view, element, lineTop, scale, range);
    if (start == null) continue;
    out.push(
      Decoration.widget(start, () => spacerWidget(push), {
        side: -1,
        marks: [],
        ignoreSelection: true,
        key: `page-spacer-${exact(push)}`,
      }),
    );
  }
  for (const [at, { margin, push }] of margins) {
    const target = view.state.doc.nodeAt(at);
    if (!target) continue;
    out.push(
      nodeDecoration(at, at + target.nodeSize, {
        style: `margin-top: ${exact(margin)} !important`,
        [PAGE_PUSH_ATTR]: String(push),
      }),
    );
  }
  if (padding > 0 && element) {
    const drawn = styleNumber(element.getAttribute(PAGE_PAD_ATTR) ?? "");
    const style = getComputedStyle(element);
    const base = styleNumber(style.paddingTop) - drawn;
    const ownMargin = ownMarginTop(element);
    // The padding ends the collapse: the inner margin now counts inside it, and the block
    // keeps the margin it had (the larger of its own and the inner one) outside.
    const inner = Math.min(innerMargin, padding);
    out.push(
      nodeDecoration(pos, pos + node.nodeSize, {
        style: `padding-top: ${exact(base + padding - inner)} !important; margin-top: ${exact(Math.max(ownMargin, inner))} !important`,
        [PAGE_PAD_ATTR]: String(padding),
      }),
    );
  }
  return out;
}

export type PageRenderInput = {
  view: EditorView;
  flow: PageFlow;
  geometry: PageGeometry;
  /** The editor root's block elements, one per top-level node. */
  elements: BlockList;
  scale: number;
  /** Where the first page's body starts in the root (its top padding), layout px. */
  bodyTop: number;
  range: Range;
};

/**
 * Update `current` for the blocks `[from, to)`: their decorations are built again from the
 * placement, every other block keeps its own. The page chrome is redrawn when the page count
 * changed. Returns the new set.
 */
export function renderPageDecorations(
  current: DecorationSet,
  input: PageRenderInput,
  from: number,
  to: number,
  pageCountChanged: boolean,
): DecorationSet {
  const { view, flow, geometry, elements, scale, range } = input;
  const { doc } = view.state;
  let start = 0;
  for (let i = 0; i < from; i++) start += doc.child(i).nodeSize;
  let end = start;
  const added: Decoration[] = [];
  for (let i = from; i < to && i < doc.childCount; i++) {
    const node = doc.child(i);
    const element = elements.get(i) ?? undefined;
    added.push(...blockDecorations(view, flow, geometry, i, end, node, element, scale, range));
    end += node.nodeSize;
  }
  // Every decoration of those blocks, the node decorations on them included; not the chrome.
  const stale = current
    .find(start, end, (spec) => spec.pageChrome !== true)
    .filter((deco) => deco.from >= start && deco.to <= end);
  const chromeMissing = current.find(0, 0, (spec) => spec.pageChrome === true).length === 0;
  // Nothing moved (most keys): keep the set, so the view is not refreshed at all.
  if (!pageCountChanged && !chromeMissing && sameDecorations(stale, added)) return current;
  let next = current.remove(stale);
  if (pageCountChanged || next.find(0, 0, (spec) => spec.pageChrome === true).length === 0) {
    next = next.remove(next.find(0, 0, (spec) => spec.pageChrome === true));
    const pages = flow.pageCount;
    added.push(
      Decoration.widget(0, () => chromeWidget(input.view.dom, geometry, pages, input.bodyTop), {
        side: -1,
        ignoreSelection: true,
        pageChrome: true,
        key: `page-chrome-${pages}-${geometry.period}`,
      }),
    );
  }
  return next.add(doc, added);
}

/**
 * A print copy of a page view without the engine's drawing: print paginates by itself
 * (`@page`), so the page ends, the line spacers and the pushes go. The decorations' styles are
 * inline and `!important`, which no print stylesheet can override.
 */
export function stripPageEngineDrawing(root: ParentNode): void {
  root.querySelectorAll(`[${PAGE_WIDGET_ATTR}]`).forEach((el) => el.remove());
  root.querySelectorAll<HTMLElement>(`[${PAGE_PUSH_ATTR}]`).forEach((el) => {
    el.style.removeProperty("margin-top");
    el.removeAttribute(PAGE_PUSH_ATTR);
  });
  root.querySelectorAll<HTMLElement>(`[${PAGE_PAD_ATTR}]`).forEach((el) => {
    el.style.removeProperty("padding-top");
    el.style.removeProperty("margin-top");
    el.removeAttribute(PAGE_PAD_ATTR);
  });
  root.querySelectorAll<HTMLElement>(`[${PAGE_PULL_ATTR}]`).forEach((el) => {
    for (const name of ["--page-break-fill", "--page-break-pull", "--page-break-label-shift"]) {
      el.style.removeProperty(name);
    }
    el.removeAttribute(PAGE_PULL_ATTR);
  });
}
