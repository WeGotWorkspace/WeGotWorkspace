import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * The class on a text block, list, quote or code block that follows a heading: the heading's
 * own bottom margin then sets the gap (`text-editor.css`).
 *
 * A sibling selector (`h2 + p`) did this before. Any such rule makes the browser restyle every
 * block of the document whenever a block is added or removed: a third of a second per Enter
 * on a 1,000-page Doc. A class on the block itself costs nothing of the kind.
 */
export const AFTER_HEADING_CLASS = "text-editor-after-heading";

/**
 * The class on the document's first block, for the same reason: the Docs page ends come
 * first in the root, and `.page-chrome:first-child + *` found the block after them.
 */
export const FIRST_BLOCK_CLASS = "text-editor-first-block";

/** The blocks the gap applies to, as in `text-editor.css` (task lists are `ul` too). */
const FOLLOWERS = new Set([
  "paragraph",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
]);

/** Elements that take the class when drawn without an editor (`MarkdownView`, measuring). */
const FOLLOWER_TAGS = new Set(["P", "UL", "OL", "BLOCKQUOTE", "PRE"]);
const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);

const afterHeadingKey = new PluginKey<DecorationSet>("textEditorAfterHeading");

/** Whether `node` takes the class after its previous sibling `previous`. */
export function followsHeading(previous: ProseMirrorNode | null, node: ProseMirrorNode): boolean {
  return previous?.type.name === "heading" && FOLLOWERS.has(node.type.name);
}

/** Decorations for the children of `parent` (at `start`) and everything inside them. */
function collect(
  parent: ProseMirrorNode,
  start: number,
  from: number,
  to: number,
  out: Decoration[],
): void {
  let previous: ProseMirrorNode | null = null;
  parent.forEach((child, offset, index) => {
    const pos = start + offset;
    const end = pos + child.nodeSize;
    if (index > 0) previous = parent.child(index - 1);
    if (end < from || pos > to) return;
    if (start === 0 && index === 0) {
      out.push(Decoration.node(pos, end, { class: FIRST_BLOCK_CLASS }));
    } else if (followsHeading(previous, child)) {
      out.push(Decoration.node(pos, end, { class: AFTER_HEADING_CLASS }));
    }
    // Headings only sit in blocks that hold blocks: no need to look inside text.
    if (!child.isTextblock && !child.isLeaf) collect(child, pos + 1, from, to, out);
  });
}

function decorationsFor(doc: ProseMirrorNode): DecorationSet {
  const out: Decoration[] = [];
  collect(doc, 0, 0, doc.content.size, out);
  return DecorationSet.create(doc, out);
}

/** The top-level blocks a transaction changed, with one block on each side (its neighbours). */
function changedRange(tr: Transaction): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  tr.mapping.maps.forEach((map, index) => {
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const rest = tr.mapping.slice(index + 1);
      from = Math.min(from, rest.map(newStart, -1));
      to = Math.max(to, rest.map(newEnd, 1));
    });
  });
  if (from === Infinity) return null;
  const { doc } = tr;
  const size = doc.content.size;
  const $from = doc.resolve(Math.max(0, Math.min(from, size)));
  const $to = doc.resolve(Math.max(0, Math.min(to, size)));
  const first = Math.max(0, $from.index(0) - 1);
  const last = Math.min(doc.childCount - 1, $to.index(0) + 1);
  if (last < first) return { from: 0, to: size };
  let start = 0;
  for (let index = 0; index < first; index++) start += doc.child(index).nodeSize;
  let end = start;
  for (let index = first; index <= last; index++) end += doc.child(index).nodeSize;
  return { from: start, to: end };
}

function update(tr: Transaction, set: DecorationSet): DecorationSet {
  if (!tr.docChanged) return set;
  const range = changedRange(tr);
  const mapped = set.map(tr.mapping, tr.doc);
  if (!range) return mapped;
  const stale = mapped
    .find(range.from, range.to, () => true)
    .filter((deco) => deco.from >= range.from && deco.to <= range.to);
  const fresh: Decoration[] = [];
  collect(tr.doc, 0, range.from, range.to, fresh);
  // Keep only what lies fully inside the range (`collect` walks the blocks that touch it).
  const inside = fresh.filter((deco) => deco.from >= range.from && deco.to <= range.to);
  return mapped.remove(stale).add(tr.doc, inside);
}

export function createAfterHeadingPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: afterHeadingKey,
    state: {
      init: (_config, state) => decorationsFor(state.doc),
      apply: (tr, set) => update(tr, set),
    },
    props: {
      decorations: (state) => afterHeadingKey.getState(state),
    },
  });
}

export const TextEditorAfterHeading = Extension.create({
  name: "textEditorAfterHeading",
  addProseMirrorPlugins() {
    return [createAfterHeadingPlugin()];
  },
});

/** The same classes on blocks drawn without an editor: `root`'s children and below. */
export function markAfterHeadings(root: Element): void {
  for (const el of Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
    const next = el.nextElementSibling;
    if (next && FOLLOWER_TAGS.has(next.tagName) && HEADING_TAGS.has(el.tagName)) {
      next.classList.add(AFTER_HEADING_CLASS);
    }
  }
}
