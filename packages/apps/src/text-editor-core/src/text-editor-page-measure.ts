import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { PageAtom, PageBlock } from "@/text-editor-core/src/text-editor-page-flow";

/**
 * Docs page engine (#3308): measure top-level blocks into atoms for `text-editor-page-flow.ts`.
 *
 * The document is laid out without pages, so every read here is one layout of the plain
 * flow. A block becomes its line boxes (from text rects) or one whole box when it keeps its own layout: a table row, an image,
 * a rule, an element with overflow, an empty paragraph shown as a table. Reads are in screen
 * px and are divided by the page column's scale (Fit to width), never by a rounded size.
 */

const BOX_DISPLAY =
  /^(table|inline-table|flow-root|flex|inline-flex|grid|inline-grid|inline-block)$/;
const BOX_TAGS = new Set(["IMG", "HR", "VIDEO", "IFRAME", "CANVAS", "SVG"]);
/** Two text rects closer than this overlap the same line. */
const SAME_LINE_PX = 1;
const FORCED_BREAK_SELECTOR = '[data-type="page-break"]';

function keepsOwnLayout(el: Element, style: CSSStyleDeclaration): boolean {
  if (BOX_TAGS.has(el.tagName.toUpperCase())) return true;
  if (BOX_DISPLAY.test(style.display)) return true;
  const clips = (value: string) => value !== "visible" && value !== "clip" && value !== "";
  return clips(style.overflowX) || clips(style.overflowY);
}

/** Only inline content: the element is one inline formatting context, read through its text. */
function inlineOnly(el: Element): boolean {
  for (const child of Array.from(el.children)) {
    const display = getComputedStyle(child).display;
    if (!display.startsWith("inline") && display !== "none" && display !== "contents") {
      return false;
    }
  }
  return true;
}

/** Line boxes from text rects, top to bottom, merging rects of one line. */
function lineBoxes(rects: readonly DOMRect[]): [number, number][] {
  const sorted = rects.filter((rect) => rect.height > 0).sort((a, b) => a.top - b.top);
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

type Reader = {
  /** Screen y of the block's top, and the scale to divide by. */
  top: number;
  scale: number;
  range: Range;
};

function toLayout(reader: Reader, y: number): number {
  return (y - reader.top) / reader.scale;
}

/** A whole box (it keeps its own layout); lines are plain atoms. */
type MeasuredAtom = PageAtom & { box?: true };

function pushBox(out: MeasuredAtom[], reader: Reader, rect: DOMRect): void {
  if (rect.height > 0) {
    out.push({ top: toLayout(reader, rect.top), bottom: toLayout(reader, rect.bottom), box: true });
  }
}

/** Atoms of `el`, appended to `out` in layout px from the block's top. */
function collectAtoms(el: Element, out: MeasuredAtom[], reader: Reader): void {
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
    pushBox(out, reader, rect);
    return;
  }
  if (!inlineOnly(el)) {
    for (const child of Array.from(el.children)) collectAtoms(child, out, reader);
    return;
  }
  reader.range.selectNodeContents(el);
  const lines = lineBoxes(Array.from(reader.range.getClientRects()));
  if (lines.length === 0) {
    pushBox(out, reader, rect);
    return;
  }
  const { scale } = reader;
  const contentTop =
    rect.top + (parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) || 0) * scale;
  const contentBottom =
    rect.bottom -
    (parseFloat(style.borderBottomWidth) + parseFloat(style.paddingBottom) || 0) * scale;
  // The text sits at the same offset inside every line box of one font (the half-leading is
  // not split evenly: 2.0 px above and 2.6 px below at 16/25.6 px), so each line box starts
  // that offset above its text, as the first one does above the content top.
  const offset = lines[0][0] - contentTop;
  const lineTop = (index: number) => (index === 0 ? contentTop : lines[index][0] - offset);
  lines.forEach((_, index) => {
    const end = index === lines.length - 1 ? contentBottom : lineTop(index + 1);
    out.push({ top: toLayout(reader, lineTop(index)), bottom: toLayout(reader, end) });
  });
}

/** Atoms and height of one block, in layout px from its own top. */
export type BlockShape = Omit<PageBlock, "gapBefore">;

export function measureBlockShape(el: Element, scale: number, range: Range): BlockShape {
  const rect = el.getBoundingClientRect();
  const height = rect.height / scale;
  if (el.matches(FORCED_BREAK_SELECTOR)) return { height: 0, atoms: [], forcedBreak: true };
  const measured: MeasuredAtom[] = [];
  collectAtoms(el, measured, { top: rect.top, scale, range });
  const atoms: PageAtom[] = measured.map(({ top, bottom }) => ({ top, bottom }));
  // Only a box moves with its block: a page end moves a line inside its block, which grows.
  const first = measured[0];
  const wholeBox =
    measured.length === 1 &&
    first.box === true &&
    Math.abs(first.top) < 0.5 &&
    Math.abs(first.bottom - height) < 0.5;
  return wholeBox ? { height, atoms, wholeBox } : { height, atoms };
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
};

/** Screen y of the root's content top (inside border and padding). */
function contentTop(root: HTMLElement, scale: number): number {
  const style = getComputedStyle(root);
  const inset = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0);
  return root.getBoundingClientRect().top + inset * scale;
}

/**
 * The editor root's block elements, one per top-level node. Null when they do not line up
 * one to one (a widget or a node view added an element): the caller measures nothing then.
 */
export function blockElements(root: HTMLElement, doc: ProseMirrorNode): Element[] | null {
  const elements = Array.from(root.children).filter(
    (el) => !(el as HTMLElement).dataset?.pageEngineWidget,
  );
  return elements.length === doc.childCount ? elements : null;
}

/**
 * Measure top-level blocks `[from, to)` in one read pass. Shapes of unchanged nodes come from
 * the cache; every block's gap to the one before is read again (it depends on both).
 */
export function measureBlocks(
  target: MeasureTarget,
  elements: readonly Element[],
  from: number,
  to: number,
  cache: BlockShapeCache,
  range: Range = document.createRange(),
): PageBlock[] {
  const { doc, scale } = target;
  const blocks: PageBlock[] = [];
  let previousBottom =
    from > 0
      ? elements[from - 1].getBoundingClientRect().bottom
      : contentTop(target.root, target.scale);
  for (let i = from; i < to; i++) {
    const el = elements[i];
    const node = doc.child(i);
    const rect = el.getBoundingClientRect();
    let shape = cache.get(node);
    if (!shape) {
      shape = measureBlockShape(el, scale, range);
      cache.set(node, shape);
    }
    blocks.push({ ...shape, gapBefore: (rect.top - previousBottom) / scale });
    previousBottom = rect.bottom;
  }
  return blocks;
}
