import { DOMSerializer, type Node as PmNode } from "@tiptap/pm/model";
import {
  AFTER_HEADING_CLASS,
  followsHeading,
  markAfterHeadings,
} from "@/text-editor-core/src/text-editor-after-heading";
import type { EditorView } from "@tiptap/pm/view";
import type { PageAtom, PageFlow } from "@/text-editor-core/src/text-editor-page-flow";
import {
  measureBlockShape,
  PAGE_VIRTUAL_CLASS,
  viewBlocks,
  type BlockShape,
  type BlockShapeCache,
} from "@/text-editor-core/src/text-editor-page-measure";

/**
 * Open a long book without laying it all out (#3308, spike). Far blocks start as placeholders at
 * an estimated height, learned from the blocks measured for real; the rest of the book is then
 * measured in the background, a few blocks at a time, outside the document
 * ({@link measureOffscreen}), and each placeholder takes its measured height.
 */

/** What is learned per kind of block (type, heading level). */
type Kind = {
  /** Height of one line. */
  lineHeight: number;
  /** Characters on a full line. */
  charsPerLine: number;
  /** Height besides the lines (padding). */
  extra: number;
  /** Measured height over the raw estimate (containers: lists, quotes). */
  ratio: number;
  samples: number;
};

const DEFAULT_LINE = 24;
const DEFAULT_CHARS = 90;
/** Heading sizes relative to body text, before any heading was measured. */
const HEADING_SCALE = [1, 2, 1.5, 1.25, 1.1, 1, 0.9];
/** After this many samples a kind changes slowly (a running mean). */
const MAX_WEIGHT = 50;

function kindKey(node: PmNode): string {
  return node.type.name === "heading" ? `heading${node.attrs.level ?? 1}` : node.type.name;
}

function mean(old: number, sample: number, n: number): number {
  const w = Math.min(n, MAX_WEIGHT);
  return (old * w + sample) / (w + 1);
}

export class BlockEstimator {
  private readonly kinds = new Map<string, Kind>();

  private body(): Kind {
    return (
      this.kinds.get("paragraph") ?? {
        lineHeight: DEFAULT_LINE,
        charsPerLine: DEFAULT_CHARS,
        extra: 0,
        ratio: 1,
        samples: 0,
      }
    );
  }

  private kind(node: PmNode): Kind {
    const known = this.kinds.get(kindKey(node));
    if (known) return known;
    const body = this.body();
    const scale = node.type.name === "heading" ? (HEADING_SCALE[node.attrs.level ?? 1] ?? 1) : 1;
    return {
      lineHeight: body.lineHeight * scale,
      charsPerLine: body.charsPerLine / scale,
      extra: 0,
      ratio: 1,
      samples: 0,
    };
  }

  /** Lines of a text block at `charsPerLine`; a code block has one per source line. */
  private lines(node: PmNode, kind: Kind, narrower = 1): number {
    if (node.type.spec.code) return node.textContent.split("\n").length;
    const chars = node.textContent.length;
    return Math.max(1, Math.ceil(chars / Math.max(1, kind.charsPerLine * narrower)));
  }

  /** The estimate before any ratio: text blocks by their lines, containers by their children. */
  private raw(node: PmNode, narrower = 1): number {
    if (node.isTextblock) {
      const kind = this.kind(node);
      return this.lines(node, kind, narrower) * kind.lineHeight + kind.extra;
    }
    if (node.isLeaf) return this.body().lineHeight;
    let sum = 0;
    // Lists and quotes indent their content a little.
    node.forEach((child) => (sum += this.raw(child, narrower * 0.94)));
    return sum;
  }

  /** Learn from a block measured for real. */
  learn(node: PmNode, shape: BlockShape): void {
    if (shape.forcedBreak || shape.height <= 0) return;
    const key = kindKey(node);
    if (node.isTextblock && shape.atoms.length > 0) {
      const lines = shape.atoms.length;
      const lineHeight = shape.atoms[0]!.bottom - shape.atoms[0]!.top || DEFAULT_LINE;
      const kind = this.kind(node);
      const chars = node.textContent.length;
      const next: Kind = { ...kind, samples: kind.samples + 1 };
      next.lineHeight = mean(kind.lineHeight, lineHeight, kind.samples);
      next.extra = mean(kind.extra, Math.max(0, shape.height - lines * lineHeight), kind.samples);
      // Only a block of two or more lines says how many characters fit on one.
      if (lines >= 2 && !node.type.spec.code) {
        next.charsPerLine = mean(kind.charsPerLine, chars / (lines - 0.5), kind.samples);
      }
      this.kinds.set(key, next);
      return;
    }
    const raw = this.raw(node);
    if (raw <= 0) return;
    const kind = this.kind(node);
    this.kinds.set(key, {
      ...kind,
      ratio: mean(kind.ratio, shape.height / raw, kind.samples),
      samples: kind.samples + 1,
    });
  }

  height(node: PmNode): number {
    const kind = this.kind(node);
    return Math.max(1, this.raw(node) * (node.isTextblock ? 1 : kind.ratio));
  }

  /** An estimated shape: lines of the kind's height, for the flow to break between. */
  estimate(node: PmNode): BlockShape {
    const height = this.height(node);
    const line = node.isTextblock ? this.kind(node).lineHeight : this.body().lineHeight;
    const count = Math.max(1, Math.round(height / Math.max(1, line)));
    const step = height / count;
    const atoms: PageAtom[] = Array.from({ length: count }, (_, i) => ({
      top: i * step,
      bottom: (i + 1) * step,
    }));
    return { height, atoms };
  }
}

const PAGE_FAR_CLASS = "text-editor-page-far";

/**
 * Measure block shapes outside the document: each node drawn by its schema (`toDOM`) into a
 * hidden box with the editor root's classes and page variables, next to the root (so the same
 * styles and screen scale apply). Only for blocks without node views of their own.
 */
export class OffscreenMeasurer {
  private box: HTMLElement | null = null;
  private range: Range | null = null;

  constructor(private readonly view: EditorView) {}

  private ensureBox(): HTMLElement | null {
    const root = this.view.dom as HTMLElement;
    const parent = root.parentElement;
    if (!parent) return null;
    let box = this.box;
    if (!box || box.parentElement !== parent) {
      box = document.createElement("div");
      box.setAttribute("aria-hidden", "true");
      box.setAttribute("data-page-measure", "");
      parent.append(box);
      this.box = box;
    }
    box.className = root.className.replace(PAGE_FAR_CLASS, "").trim();
    box.style.cssText = root.style.cssText;
    box.style.position = "absolute";
    box.style.top = "0";
    box.style.left = "0";
    box.style.visibility = "hidden";
    box.style.pointerEvents = "none";
    box.style.contain = "layout style";
    return box;
  }

  /** `afterHeading[k]`: block `k` follows a heading in the document (its top margin goes). */
  measure(
    nodes: readonly PmNode[],
    scale: number,
    afterHeading: readonly boolean[] = [],
  ): BlockShape[] | null {
    const box = this.ensureBox();
    if (!box) return null;
    const serializer = DOMSerializer.fromSchema(this.view.state.schema);
    const elements = nodes.map((node, k) => {
      const el = serializer.serializeNode(node) as HTMLElement;
      // The editor draws these classes as decorations; the schema alone does not.
      if (afterHeading[k]) el.classList.add(AFTER_HEADING_CLASS);
      markAfterHeadings(el);
      return el;
    });
    box.replaceChildren(...elements);
    this.range ??= document.createRange();
    const shapes = elements.map((el) => measureBlockShape(el, scale, this.range!));
    box.replaceChildren();
    return shapes;
  }

  destroy(): void {
    this.box?.remove();
    this.box = null;
  }
}

/** Blocks drawn by their schema alone (no node view of their own): measurable offscreen. */
const OFFSCREEN_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "blockquote",
  "codeBlock",
]);
/** Blocks per offscreen pass. */
const BATCH = 24;
/** Longest background slice (ms) when the browser gives no idle deadline. */
const SLICE_MS = 12;
/**
 * Measured shapes are handed to the engine once this many wait, or once the oldest has waited
 * `APPLY_MS`, or when nothing is left to measure. Applying resizes placeholders in the
 * document, and the next measure then lays out the whole document again: per batch of 24 that
 * was about 300 full layouts of a 1,000-page Doc.
 */
const APPLY_BLOCKS = 1000;
const APPLY_MS = 1000;

export type RefineHost = {
  view: EditorView;
  cache: BlockShapeCache;
  flow(): PageFlow | null;
  scale(): number;
  /** The first block to look at: past the near window, where scrolling goes next. */
  start(): number;
  /** Blocks `[from, from + shapes.length)` were measured (null: keep the block as it is). */
  apply(from: number, shapes: readonly (BlockShape | null)[]): void;
};

/**
 * Measures the placeholders that only have an estimate, in idle time, a batch at a time, and
 * hands the shapes to the engine: the page count and every page end settle while the book is
 * already open.
 */
export class PageRefiner {
  private handle: number | null = null;
  private idle = false;
  private readonly measurer: OffscreenMeasurer;
  /** Measured, not yet applied: each node with its shape, in the order measured. */
  private pending: { node: PmNode; shape: BlockShape }[] = [];
  private pendingSince = 0;

  constructor(private readonly host: RefineHost) {
    this.measurer = new OffscreenMeasurer(host.view);
  }

  /** Look for estimated blocks again soon. */
  kick() {
    if (this.handle != null) return;
    if (typeof requestIdleCallback === "function") {
      this.idle = true;
      this.handle = requestIdleCallback((deadline) => this.step(deadline.timeRemaining()), {
        timeout: 1000,
      });
    } else {
      this.idle = false;
      this.handle = setTimeout(() => this.step(SLICE_MS), 16) as unknown as number;
    }
  }

  private step(remaining: number) {
    this.handle = null;
    const { view, cache } = this.host;
    if (view.isDestroyed) return;
    const flow = this.host.flow();
    const { doc } = view.state;
    if (!flow || flow.blockCount !== doc.childCount) return;
    const elements = viewBlocks(view);
    const end = performance.now() + Math.max(4, Math.min(remaining, 16));
    const count = doc.childCount;
    const start = Math.min(Math.max(0, this.host.start()), count);
    let found: number[] = [];
    let more = false;
    const measure = () => {
      if (!found.length) return;
      const nodes = found.map((i) => doc.child(i));
      const after = found.map((i) => i > 0 && followsHeading(doc.child(i - 1), doc.child(i)));
      const shapes = this.measurer.measure(nodes, this.host.scale(), after);
      if (!shapes) return;
      if (!this.pending.length) this.pendingSince = performance.now();
      found.forEach((_index, k) => {
        cache.set(nodes[k]!, shapes[k]!);
        this.pending.push({ node: nodes[k]!, shape: shapes[k]! });
      });
      found = [];
    };
    for (let step = 0; step < count; step++) {
      const i = (start + step) % count;
      const node = doc.child(i);
      if (!OFFSCREEN_TYPES.has(node.type.name) || cache.get(node)) continue;
      const el = elements.get(i);
      if (!el?.classList.contains(PAGE_VIRTUAL_CLASS)) continue;
      // One batch is a run in document order: a wrap starts a new one.
      if (found.length && (found.length >= BATCH || i < found[found.length - 1]!)) measure();
      if (performance.now() > end) {
        more = true;
        break;
      }
      found.push(i);
    }
    measure();
    if (
      !more ||
      this.pending.length >= APPLY_BLOCKS ||
      performance.now() - this.pendingSince >= APPLY_MS
    ) {
      this.flush();
    }
    if (more) this.kick();
  }

  /** Hands the waiting shapes to the engine, one call per run of neighbouring blocks. */
  private flush() {
    const pending = this.pending;
    this.pending = [];
    if (!pending.length) return;
    const { doc } = this.host.view.state;
    // Found by node: an edit since the measure can have moved blocks. A node no longer in the
    // document is dropped (its edit measured it anyway).
    const shapes = new Map(pending.map((entry) => [entry.node, entry.shape]));
    const runs: { from: number; shapes: BlockShape[] }[] = [];
    doc.forEach((node, _offset, index) => {
      const shape = shapes.get(node);
      if (!shape) return;
      const last = runs[runs.length - 1];
      if (last && last.from + last.shapes.length === index) last.shapes.push(shape);
      else runs.push({ from: index, shapes: [shape] });
    });
    for (const run of runs) this.host.apply(run.from, run.shapes);
  }

  destroy() {
    if (this.handle != null) {
      if (this.idle) cancelIdleCallback(this.handle);
      else clearTimeout(this.handle);
    }
    this.measurer.destroy();
  }
}
