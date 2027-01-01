import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type {
  PageAtom,
  PageBlock,
  PageBoxAnchor,
} from "@/text-editor-core/src/text-editor-page-flow";

/**
 * Docs page engine (#3308): measure top-level blocks into atoms for `text-editor-page-flow.ts`.
 *
 * The document is laid out without pages, so every read here is one layout of the plain
 * flow. A block becomes its line boxes (from text rects) or one whole box when it keeps its own layout: a table row, an image,
 * a rule, an element with overflow, an empty paragraph shown as a table. Reads are in screen
 * px and are divided by the page column's scale (Fit to width), never by a rounded size.
 *
 * Once pages are drawn, the document holds the engine's spacers: a float before a pushed line
 * (`data-page-engine-spacer`) and a margin on a pushed box (`data-page-push`). Every read takes
 * them out again, so a block measures the same with its page ends drawn or not.
 */

/** A float the engine puts before a line it moves to the next page. */
export const PAGE_SPACER_ATTR = "data-page-engine-spacer";
/** On a box the engine moved to the next page with a margin: the px it added. */
export const PAGE_PUSH_ATTR = "data-page-push";
/** On a block whose first box the engine moved down with top padding: the px it added. */
export const PAGE_PAD_ATTR = "data-page-pad";
/** On a forced break: the px it is pulled up against the block before it. */
export const PAGE_PULL_ATTR = "data-page-pull";
/** Any element the engine adds to the editor (spacers, page chrome): not a block. */
export const PAGE_WIDGET_ATTR = "data-page-engine-widget";

const BOX_DISPLAY =
  /^(table|inline-table|flow-root|flex|inline-flex|grid|inline-grid|inline-block)$/;
const BOX_TAGS = new Set(["IMG", "HR", "VIDEO", "IFRAME", "CANVAS", "SVG"]);
/** Two text rects closer than this overlap the same line. */
const SAME_LINE_PX = 1;
const FORCED_BREAK_SELECTOR = '[data-type="page-break"]';

function isSpacer(el: Element): boolean {
  return el.hasAttribute(PAGE_SPACER_ATTR);
}

function keepsOwnLayout(el: Element, style: CSSStyleDeclaration): boolean {
  if (BOX_TAGS.has(el.tagName.toUpperCase())) return true;
  if (BOX_DISPLAY.test(style.display)) return true;
  const clips = (value: string) => value !== "visible" && value !== "clip" && value !== "";
  return clips(style.overflowX) || clips(style.overflowY);
}

/** Only inline content: the element is one inline formatting context, read through its text. */
function inlineOnly(el: Element): boolean {
  for (const child of Array.from(el.children)) {
    if (isSpacer(child)) continue;
    const display = getComputedStyle(child).display;
    if (!display.startsWith("inline") && display !== "none" && display !== "contents") {
      return false;
    }
  }
  return true;
}

/** Line boxes from text rects, top to bottom, merging rects of one line. */
function lineBoxes(rects: readonly { top: number; bottom: number }[]): [number, number][] {
  const sorted = [...rects].sort((a, b) => a.top - b.top);
  const lines: [number, number][] = [];
  for (const rect of sorted) {
    const last = lines.at(-1);
    if (last && rect.top < last[1] - SAME_LINE_PX) {
      last[0] = Math.min(last[0], rect.top);
      last[1] = Math.max(last[1], rect.bottom);
    } else {
      lines.push([rect.top, rect.bottom]);
    }
  }
  return lines;
}

/** A spacer inside a block: where it starts in the plain flow and how tall it is (layout px). */
export type PageSpacer = { top: number; height: number; rect?: DOMRect };

/** The engine's spacers inside `el`, from `top` (screen y of the block's top). */
export function spacersIn(el: Element, top: number, scale: number): PageSpacer[] {
  const out: PageSpacer[] = [];
  // Padding the engine added at the block's top: everything inside starts that much lower.
  const pad = parseFloat(el.getAttribute(PAGE_PAD_ATTR) ?? "") || 0;
  if (pad > 0) out.push({ top: 0, height: pad });
  for (const spacer of Array.from(el.querySelectorAll(`[${PAGE_SPACER_ATTR}]`))) {
    const rect = spacer.getBoundingClientRect();
    out.push({
      top: snapLayout((rect.top - top) / scale),
      height: snapLayout(rect.height / scale),
      rect,
    });
  }
  for (const pushed of Array.from(el.querySelectorAll(`[${PAGE_PUSH_ATTR}]`))) {
    const push = parseFloat(pushed.getAttribute(PAGE_PUSH_ATTR) ?? "") || 0;
    const rect = pushed.getBoundingClientRect();
    out.push({ top: snapLayout((rect.top - top) / scale) - push, height: push });
  }
  return out;
}

/**
 * Layout px on the browser's grid (1/64 px). Under Fit to width a screen distance divided by
 * the scale lands between grid steps; the browser draws a push rounded to the grid, so the
 * engine reads on it too, or each drawn push would drift by a fraction.
 */
export function snapLayout(value: number): number {
  return Math.round(value * 64) / 64;
}

/** Layout px a screen y moves down by the spacers above `ref` (also a screen y). */
function shiftAbove(spacers: readonly PageSpacer[], top: number, scale: number, ref: number) {
  const at = (ref - top) / scale;
  let shift = 0;
  for (const spacer of spacers) if (spacer.top <= at - 0.25) shift += spacer.height;
  return shift;
}

/** Screen y `y` as layout px in the plain flow from the block's top; `ref` picks the spacers. */
export function plainY(
  spacers: readonly PageSpacer[],
  top: number,
  scale: number,
  y: number,
  ref = y,
): number {
  return snapLayout((y - top) / scale) - shiftAbove(spacers, top, scale, ref);
}

/** Where a box's document node is: its offset from the block's start and its own margin. */
export type AnchorResolver = (el: Element) => PageBoxAnchor | null;

type Reader = {
  /** Screen y of the block's top, and the scale to divide by. */
  top: number;
  scale: number;
  range: Range;
  spacers: readonly PageSpacer[];
  anchor?: AnchorResolver;
};

function toLayout(reader: Reader, y: number, ref = y): number {
  return plainY(reader.spacers, reader.top, reader.scale, y, ref);
}

/** A whole box (it keeps its own layout); lines are plain atoms. */
type MeasuredAtom = PageAtom & { box?: true; anchor?: PageBoxAnchor | null };

function pushBox(out: MeasuredAtom[], reader: Reader, rect: DOMRect, el?: Element): void {
  if (rect.height > 0) {
    out.push({
      top: toLayout(reader, rect.top),
      bottom: toLayout(reader, rect.bottom, rect.top),
      box: true,
      anchor: el && reader.anchor ? reader.anchor(el) : null,
    });
  }
}

/** The spacer floats' own boxes are in a range's rects too: drop them. */
function isSpacerRect(rect: DOMRect, spacers: readonly PageSpacer[]): boolean {
  return spacers.some(
    (spacer) =>
      spacer.rect != null &&
      Math.abs(spacer.rect.top - rect.top) < 0.5 &&
      Math.abs(spacer.rect.height - rect.height) < 0.5 &&
      Math.abs(spacer.rect.left - rect.left) < 0.5,
  );
}

/** Atoms of `el`, appended to `out` in layout px from the block's top. */
function collectAtoms(el: Element, out: MeasuredAtom[], reader: Reader): void {
  if (isSpacer(el)) return;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.position === "absolute" || style.position === "fixed") {
    return;
  }
  if (style.display === "contents") {
    for (const child of Array.from(el.children)) collectAtoms(child, out, reader);
    return;
  }
  const rect = el.getBoundingClientRect();
  if (keepsOwnLayout(el, style)) {
    pushBox(out, reader, rect, el);
    return;
  }
  if (!inlineOnly(el)) {
    for (const child of Array.from(el.children)) collectAtoms(child, out, reader);
    return;
  }
  reader.range.selectNodeContents(el);
  // Text rects as plain-flow layout px, spacers taken out: line boxes are found in the flow
  // without pages, as when nothing is drawn.
  const rects = Array.from(reader.range.getClientRects())
    .filter((r) => r.height > 0 && !isSpacerRect(r, reader.spacers))
    .map((r) => ({ top: toLayout(reader, r.top), bottom: toLayout(reader, r.bottom, r.top) }));
  const lines = lineBoxes(rects);
  if (lines.length === 0) {
    pushBox(out, reader, rect, el);
    return;
  }
  const { scale } = reader;
  const contentTop = toLayout(
    reader,
    rect.top + (parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) || 0) * scale,
  );
  const contentBottom = toLayout(
    reader,
    rect.bottom -
      (parseFloat(style.borderBottomWidth) + parseFloat(style.paddingBottom) || 0) * scale,
  );
  // The text sits at the same offset inside every line box of one font (the half-leading is
  // not split evenly: 2.0 px above and 2.6 px below at 16/25.6 px), so each line box starts
  // that offset above its text, as the first one does above the content top.
  const offset = lines[0][0] - contentTop;
  const lineTop = (index: number) => (index === 0 ? contentTop : lines[index][0] - offset);
  lines.forEach((_, index) => {
    const end = index === lines.length - 1 ? contentBottom : lineTop(index + 1);
    out.push({ top: lineTop(index), bottom: end });
  });
}

/** Atoms and height of one block, in layout px from its own top. */
export type BlockShape = Omit<PageBlock, "gapBefore">;

export function measureBlockShape(
  el: Element,
  scale: number,
  range: Range,
  anchor?: AnchorResolver,
): BlockShape {
  const rect = el.getBoundingClientRect();
  if (el.matches(FORCED_BREAK_SELECTOR)) return { height: 0, atoms: [], forcedBreak: true };
  const spacers = spacersIn(el, rect.top, scale);
  const height = plainY(spacers, rect.top, scale, rect.bottom);
  const measured: MeasuredAtom[] = [];
  collectAtoms(el, measured, { top: rect.top, scale, range, spacers, anchor });
  const atoms: PageAtom[] = measured.map(({ top, bottom }) => ({ top, bottom }));
  const anchors = measured.map((atom) => atom.anchor ?? null);
  // Only a box moves with its block: a page end moves a line inside its block, which grows.
  const first = measured[0];
  const wholeBox =
    measured.length === 1 &&
    first.box === true &&
    Math.abs(first.top) < 0.5 &&
    Math.abs(first.bottom - height) < 0.5;
  const shape: BlockShape = { height, atoms };
  if (anchors.some(Boolean)) shape.anchors = anchors;
  if (wholeBox) shape.wholeBox = true;
  return shape;
}

/**
 * Shapes cached per block node: ProseMirror nodes are immutable, so an unchanged block keeps
 * its entry. An entry is only good for the generation it was measured in; the generation goes
 * up whenever the layout can change without an edit (width, paper, a late image or font).
 */
export class BlockShapeCache {
  private entries = new WeakMap<ProseMirrorNode, { generation: number; shape: BlockShape }>();
  private generation = 0;

  invalidate(): void {
    this.generation += 1;
  }

  get(node: ProseMirrorNode): BlockShape | undefined {
    const entry = this.entries.get(node);
    return entry && entry.generation === this.generation ? entry.shape : undefined;
  }

  set(node: ProseMirrorNode, shape: BlockShape): void {
    this.entries.set(node, { generation: this.generation, shape });
  }

  delete(node: ProseMirrorNode): void {
    this.entries.delete(node);
  }
}

export type MeasureTarget = {
  /** The editor root: its children are the top-level blocks, in document order. */
  root: HTMLElement;
  doc: ProseMirrorNode;
  scale: number;
  /** Document anchors of boxes inside the block starting at `blockPos`. */
  anchor?: (el: Element, blockPos: number) => PageBoxAnchor | null;
  /** The shape of a placeholder block (a far block not drawn) with nothing cached. */
  estimate?: (node: ProseMirrorNode) => BlockShape;
  /** A block was measured for real. */
  learn?: (node: ProseMirrorNode, shape: BlockShape) => void;
};

/** A far block drawn as an empty element of its placement's height. */
export const PAGE_VIRTUAL_CLASS = "text-editor-page-virtual";

/** Screen y of the root's content top (inside border and padding). */
function contentTop(root: HTMLElement, scale: number): number {
  const style = getComputedStyle(root);
  const inset = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0);
  return root.getBoundingClientRect().top + inset * scale;
}

/**
 * The editor root's block elements, one per top-level node, looked up one at a time: on a
 * long book, copying every child of the root costs more than measuring the changed blocks.
 * `get` is null when a block has no element of its own in the root (the view is between
 * states): the caller measures nothing then.
 */
export type BlockList = {
  readonly count: number;
  get(index: number): Element | null;
  indexOf(el: Element): number;
};

/** The minimum of a ProseMirror view that `viewBlocks` reads. */
type BlockView = {
  dom: HTMLElement;
  state: { doc: ProseMirrorNode };
  nodeDOM(pos: number): Node | null;
  posAtDOM(node: Node, offset: number): number;
};

/** ProseMirror's own tree of the root's children (internal): node views and widgets. */
type RootDescs = {
  node: ProseMirrorNode;
  children: readonly { node?: ProseMirrorNode | null; dom: Node }[];
};

function rootDescs(view: BlockView): RootDescs | null {
  const docView = (view as { docView?: RootDescs }).docView;
  return docView && Array.isArray(docView.children) ? docView : null;
}

/**
 * Block elements through the view, walked on from the last lookup, not from 0: through the
 * view's own children when it has them (`nodeDOM` walks the root from the start on every call,
 * which made a pass over a long book quadratic), else through positions.
 */
export function viewBlocks(view: BlockView): BlockList {
  const { doc } = view.state;
  const descs = rootDescs(view);
  let index = 0;
  let pos = 0;
  let descIndex = 0;
  const fromDescs = (target: number): Element | null => {
    const children = descs!.children;
    if (target < index) {
      index = 0;
      descIndex = 0;
    }
    // Widgets (the page chrome, a caret) sit between the blocks: they have no node.
    for (; descIndex < children.length; descIndex++) {
      if (!children[descIndex]!.node) continue;
      if (index === target) break;
      index += 1;
    }
    const desc = children[descIndex];
    // A view drawn for this document has one child per block, in order (an unchanged block
    // can keep an equal node of an older document, so nodes are not compared one by one).
    if (!desc || descs!.node !== doc) return null;
    const dom = desc.dom;
    return dom instanceof Element && dom.parentElement === view.dom ? dom : null;
  };
  return {
    count: doc.childCount,
    get(target) {
      if (target < 0 || target >= doc.childCount) return null;
      if (descs) return fromDescs(target);
      if (target < index) {
        index = 0;
        pos = 0;
      }
      while (index < target) pos += doc.child(index++).nodeSize;
      const dom = view.nodeDOM(pos);
      return dom instanceof Element && dom.parentElement === view.dom ? dom : null;
    },
    indexOf(el) {
      if (el.parentElement !== view.dom) return -1;
      try {
        return doc.resolve(view.posAtDOM(el, 0)).index(0);
      } catch {
        return -1;
      }
    },
  };
}

/** Block elements from the root's children (tests, and a root without a view). */
export function blockElements(root: HTMLElement, doc: ProseMirrorNode): BlockList | null {
  const elements = Array.from(root.children).filter((el) => !el.hasAttribute(PAGE_WIDGET_ATTR));
  if (elements.length !== doc.childCount) return null;
  return {
    count: elements.length,
    get: (index) => elements[index] ?? null,
    indexOf: (el) => elements.indexOf(el),
  };
}

/**
 * Measure top-level blocks `[from, to)` in one read pass. Shapes of unchanged nodes come from
 * the cache; every block's gap to the one before is read again (it depends on both).
 */
export function measureBlocks(
  target: MeasureTarget,
  elements: BlockList,
  from: number,
  to: number,
  cache: BlockShapeCache,
  range: Range = document.createRange(),
): PageBlock[] | null {
  const { doc, scale } = target;
  const blocks: PageBlock[] = [];
  const before = from > 0 ? elements.get(from - 1) : null;
  if (from > 0 && !before) return null;
  let previousBottom = before
    ? before.getBoundingClientRect().bottom
    : contentTop(target.root, target.scale);
  let pos = 0;
  for (let i = 0; i < from; i++) pos += doc.child(i).nodeSize;
  for (let i = from; i < to; i++) {
    const el = elements.get(i);
    if (!el) return null;
    const node = doc.child(i);
    const rect = el.getBoundingClientRect();
    let shape = cache.get(node);
    if (!shape && target.estimate && el.classList.contains(PAGE_VIRTUAL_CLASS)) {
      // Nothing inside to measure: an estimate, not cached, until it is measured for real.
      shape = target.estimate(node);
    } else if (!shape) {
      const blockPos = pos;
      const anchor = target.anchor
        ? (box: Element) => target.anchor?.(box, blockPos) ?? null
        : undefined;
      shape = measureBlockShape(el, scale, range, anchor);
      cache.set(node, shape);
      target.learn?.(node, shape);
    }
    // The block's own push (a margin) or pull (a forced break) is drawn, not part of the flow.
    const push = parseFloat(el.getAttribute(PAGE_PUSH_ATTR) ?? "") || 0;
    const pull = parseFloat(el.getAttribute(PAGE_PULL_ATTR) ?? "") || 0;
    blocks.push({
      ...shape,
      gapBefore: snapLayout((rect.top - previousBottom) / scale) - push + pull,
    });
    previousBottom = rect.bottom;
    pos += node.nodeSize;
  }
  return blocks;
}
