import type { Editor } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";

/**
 * Markdown per top-level block, cached by block node (#3306).
 *
 * `tiptap-markdown` (on `prosemirror-markdown`) appends to one output string and reads it
 * back after every block and mark, so one whole conversion is O(n²) in document length.
 * Here each top-level block is rendered on its own short string, with the library's own
 * state class and node rules, and the parts are joined. ProseMirror keeps unchanged blocks
 * as the same objects across edits, so after a key press only the edited block (and the
 * block after it, whose join depends on it) is rendered again.
 *
 * The bytes are the same as a whole-document conversion. The library carries this from
 * one top-level block to the next, and each one is carried here too:
 *
 * - `closed`, the block that was closed last: it decides the blank lines before the next
 *   block (three newlines between two lists of the same kind, two otherwise). A block is
 *   rendered with the same `closed` it would have had, and its cache entry is reused only
 *   while that is still the same node.
 * - the end of the output: `atBlank()` and the `\!` escape before a link read at most the
 *   last {@link TAIL} characters. A block is rendered after a copy of them.
 * - `atBlockStart`, read by the text escaper.
 * - the mark ranges tiptap-markdown trims (`trimInline`). After each render (text nodes
 *   included) it trims only the range on top of its stack. When one mark closes and the
 *   next opens before the next render (`**a***b*`, or marks in two table cells), the first
 *   range is left under the second and stays after the block. A later block's render then
 *   trims it, or nothing ever does. Each block records how many earlier ranges its renders
 *   would trim, the join replays that, and a block's text is trimmed to match.
 *
 * Ordered lists also read their siblings (the delimiter alternates between `.` and `)`
 * across adjacent lists), so for them the length of that run is part of the cache key.
 *
 * Anything this cannot reproduce exactly (state left over that is not listed above, a
 * block that rewrote the output before it) falls back to one whole-document conversion.
 */

/** How many characters of earlier output any rule reads (`atBlank`, the `\!` escape). */
const TAIL = 2;
const PROBE = "__wgwMarkdownProbe";
const NOOP = "__wgwMarkdownNoop";
const NOOP_NODE = { type: { name: NOOP } };
/** Node types whose Markdown depends on the run of same-type siblings before them. */
const SIBLING_RUN_TYPES = new Set(["orderedList"]);

/** One mark range on tiptap-markdown's `inlines` stack. */
type InlineRange = { start?: number; end?: number; delimiter: string };
type RenderFn = (...args: unknown[]) => void;
type NodeRules = Record<string, RenderFn>;

type SerializerState = {
  out: string;
  closed: PmNode | null;
  atBlockStart: boolean;
  delim: string;
  inTightList: boolean;
  inAutolink?: boolean;
  inTable?: boolean;
  inBareUrl?: boolean;
  inlines: InlineRange[];
  render(node: unknown, parent: unknown, index: number): void;
  normalizeInline(inline: InlineRange): InlineRange;
};

type StateClass = new (nodes: NodeRules, marks: object, options: object) => SerializerState;

type MarkdownSerializer = {
  serialize(content: unknown): string;
  readonly nodes: NodeRules;
  readonly marks: object;
};

type MarkdownStorage = { markdown?: { serializer?: MarkdownSerializer } };

/** What one top-level block rendered to, and the context it was rendered in. */
type BlockEntry = {
  closedBefore: PmNode | null;
  atBlockStartBefore: boolean;
  tail: string;
  run: number;
  /** The output with the tail it was rendered after in front. */
  raw: string;
  /** Own mark ranges still on the stack after the block, bottom first. */
  leftovers: InlineRange[];
  /** How many ranges left by earlier blocks this block's renders trim. */
  pops: number;
  closedAfter: PmNode | null;
  atBlockStartAfter: boolean;
  /** False when the block cannot be joined to give the whole-document bytes. */
  exact: boolean;
  /** Text (tail removed) once its top N leftover ranges are trimmed, by N. */
  texts: Map<number, string | null>;
};

type BlockContext = Pick<BlockEntry, "closedBefore" | "atBlockStartBefore" | "tail" | "run">;

type SerializerContext = {
  State: StateClass;
  options: Record<string, unknown>;
  nodes: NodeRules;
  marks: object;
  render: SerializerState["render"];
  normalizeInline: SerializerState["normalizeInline"];
  cache: WeakMap<PmNode, BlockEntry>;
};

const contexts = new WeakMap<MarkdownSerializer, SerializerContext>();
const stats = { rendered: 0, wholeDocument: 0 };

/**
 * Since the last call: top-level blocks rendered, and conversions that fell back to the
 * whole document. For tests and the book-scale bench.
 */
export function takeMarkdownBlockStats(): { rendered: number; wholeDocument: number } {
  const taken = { ...stats };
  stats.rendered = 0;
  stats.wholeDocument = 0;
  return taken;
}

function wholeDocument(serializer: MarkdownSerializer, doc: PmNode): string {
  stats.wholeDocument += 1;
  return serializer.serialize(doc);
}

/** The serializer's state class and options, read from one probe render. */
function contextFor(serializer: MarkdownSerializer): SerializerContext {
  const known = contexts.get(serializer);
  if (known) return known;
  let probed: SerializerState | null = null;
  const probe: NodeRules = {
    [PROBE]: (state) => {
      probed = state as SerializerState;
    },
  };
  const serialize = (Object.getPrototypeOf(serializer) as MarkdownSerializer).serialize;
  serialize.call(
    { nodes: probe, marks: {} },
    {
      forEach: (render: (node: unknown, offset: number, index: number) => void) =>
        render({ type: { name: PROBE } }, 0, 0),
    },
  );
  const state = probed as SerializerState | null;
  if (!state) throw new Error("Markdown serializer state not found");
  const proto = Object.getPrototypeOf(state) as SerializerState;
  const context: SerializerContext = {
    State: state.constructor as StateClass,
    options: { ...(state as unknown as { options: Record<string, unknown> }).options },
    nodes: { ...serializer.nodes, [NOOP]: () => {} },
    marks: serializer.marks,
    render: proto.render,
    normalizeInline: proto.normalizeInline,
    cache: new WeakMap(),
  };
  contexts.set(serializer, context);
  return context;
}

function newState(context: SerializerContext): SerializerState {
  return new context.State(context.nodes, context.marks, { ...context.options });
}

/** Default values of the state fields a top-level block must leave as it found them. */
function settled(state: SerializerState): boolean {
  return (
    state.delim === "" &&
    !state.inTightList &&
    !state.inTable &&
    state.inAutolink === undefined &&
    state.inBareUrl === undefined
  );
}

/** tiptap-markdown trims a range only when both ends are set and not 0. */
function trimmable(range: InlineRange): boolean {
  return Boolean(range.start && range.end);
}

function renderBlock(
  context: SerializerContext,
  doc: PmNode,
  index: number,
  before: BlockContext,
): BlockEntry {
  stats.rendered += 1;
  const block = doc.child(index);
  const state = newState(context);
  state.out = before.tail;
  state.closed = before.closedBefore;
  state.atBlockStart = before.atBlockStartBefore;
  // Stands in for the ranges earlier blocks left on the stack: each time a render finds
  // only it on top, the whole-document conversion trims one earlier range there.
  const below: InlineRange = { start: 1, end: 1, delimiter: "" };
  state.inlines = [below];
  let pops = 0;
  let exact = true;
  state.normalizeInline = (inline) =>
    inline === below
      ? { delimiter: "", start: state.out.length, end: state.out.length }
      : context.normalizeInline.call(state, inline);
  state.render = (node, parent, at) => {
    context.render.call(state, node, parent, at);
    if (state.inlines[0] === below) return;
    if (state.inlines.length > 0) exact = false;
    pops += 1;
    state.inlines.unshift(below);
  };
  state.render(block, doc, index);
  const leftovers = state.inlines.slice(1);
  const wrote = state.out.length > before.tail.length;
  if (
    state.inlines[0] !== below ||
    !state.out.startsWith(before.tail) ||
    !settled(state) ||
    // A later trim at the end of a block that is not closed would read the next block's
    // first character, which this block does not see.
    (wrote && leftovers.some(trimmable) && state.closed !== block)
  ) {
    exact = false;
  }
  return {
    ...before,
    raw: state.out,
    leftovers,
    pops,
    closedAfter: state.closed,
    atBlockStartAfter: state.atBlockStart,
    exact,
    texts: new Map(),
  };
}

/**
 * The block's text once the top `trimmed` of its leftover ranges are trimmed, as later
 * blocks trim them in a whole-document conversion. Null when such a trim changes the
 * characters the next block was rendered after.
 */
function blockText(context: SerializerContext, entry: BlockEntry, trimmed: number): string | null {
  const known = entry.texts.get(trimmed);
  if (known !== undefined) return known;
  let text: string | null = entry.raw.slice(entry.tail.length);
  if (trimmed > 0) {
    const state = newState(context);
    state.out = entry.raw;
    state.inlines = entry.leftovers.map((range) => ({ ...range }));
    for (let i = 0; i < trimmed; i++) state.render(NOOP_NODE, null, 0);
    const out = state.out;
    text =
      out.startsWith(entry.tail) && out.slice(-TAIL) === entry.raw.slice(-TAIL)
        ? out.slice(entry.tail.length)
        : null;
  }
  entry.texts.set(trimmed, text);
  return text;
}

/** How many of each block's leftover ranges later blocks trim (the library's stack, replayed). */
function trimmedLeftovers(entries: readonly BlockEntry[]): number[] {
  const trimmed = entries.map(() => 0);
  const stack: { owner: number; stuck: boolean }[] = [];
  entries.forEach((entry, owner) => {
    for (let i = 0; i < entry.pops; i++) {
      const top = stack[stack.length - 1];
      // A range the library cannot trim stays on top for good.
      if (!top || top.stuck) break;
      stack.pop();
      trimmed[top.owner] += 1;
    }
    for (const range of entry.leftovers) stack.push({ owner, stuck: !trimmable(range) });
  });
  return trimmed;
}

/** The cached entry when it was rendered in the same context, else a new render. */
function entryFor(
  context: SerializerContext,
  doc: PmNode,
  index: number,
  before: BlockContext,
): BlockEntry {
  const block = doc.child(index);
  const cached = context.cache.get(block);
  if (
    cached &&
    cached.closedBefore === before.closedBefore &&
    cached.atBlockStartBefore === before.atBlockStartBefore &&
    cached.tail === before.tail &&
    cached.run === before.run
  ) {
    return cached;
  }
  const entry = renderBlock(context, doc, index, before);
  context.cache.set(block, entry);
  return entry;
}

/**
 * The editor document as Markdown in parts, one per top-level block, built with a cache:
 * joined, they are the same bytes as `editor.storage.markdown.getMarkdown()`. An unchanged
 * block gives the same string object as last time, so callers can cache per part (the Docs
 * word count and outline do). When a block cannot be rendered on its own the whole document
 * is one part. Null when the editor has no Markdown serializer.
 */
export function serializeMarkdownPartsByBlock(editor: Editor): readonly string[] | null {
  const serializer = (editor.storage as MarkdownStorage).markdown?.serializer;
  if (!serializer) return null;
  const doc = editor.state.doc;
  const context = contextFor(serializer);
  const entries: BlockEntry[] = [];
  let before: BlockContext = { closedBefore: null, atBlockStartBefore: false, tail: "", run: 0 };
  let run = 0;
  for (let index = 0; index < doc.childCount; index++) {
    const type = doc.child(index).type;
    run = index > 0 && doc.child(index - 1).type === type ? run + 1 : 0;
    const entry = entryFor(context, doc, index, {
      ...before,
      run: SIBLING_RUN_TYPES.has(type.name) ? run : 0,
    });
    if (!entry.exact) return [wholeDocument(serializer, doc)];
    entries.push(entry);
    before = {
      closedBefore: entry.closedAfter,
      atBlockStartBefore: entry.atBlockStartAfter,
      tail: entry.raw.slice(-TAIL),
      run: 0,
    };
  }
  const trimmed = trimmedLeftovers(entries);
  const parts: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const text = blockText(context, entries[i], trimmed[i]);
    if (text === null) return [wholeDocument(serializer, doc)];
    parts.push(text);
  }
  return parts;
}

/**
 * The editor document as Markdown, one top-level block at a time with a cache: the same
 * bytes as `editor.storage.markdown.getMarkdown()`. Null when the editor has no Markdown
 * serializer.
 */
export function serializeMarkdownByBlock(editor: Editor): string | null {
  return serializeMarkdownPartsByBlock(editor)?.join("") ?? null;
}
