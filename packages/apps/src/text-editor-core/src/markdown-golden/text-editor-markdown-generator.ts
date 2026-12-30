import type { Editor, JSONContent } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";

/**
 * Seeded random documents and edits for the Markdown differential test (#3306). Documents
 * are built as editor JSON, not Markdown, so they hold what Markdown cannot always say
 * the same way: adjacent marks (`**a***b*`), marks over whitespace, comment marks, empty
 * paragraphs, leading and trailing spaces, lists of one kind side by side.
 */

export type Random = {
  next(): number;
  int(below: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
};

/** mulberry32: small, fast, and the same sequence for the same seed on every machine. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (below) => Math.floor(next() * below),
    chance: (p) => next() < p,
    pick: (items) => items[Math.floor(next() * items.length)],
  };
}

/** Words and the characters Markdown escapes or reads as syntax. */
const TOKENS = [
  "a",
  "b",
  "word",
  "Plain",
  "x_y",
  "snake_case_name",
  "2*3",
  "*",
  "**",
  "_",
  "__",
  "`",
  "~~",
  "\\",
  "#",
  "1.",
  "2)",
  "-",
  "+",
  ">",
  "[",
  "]",
  "(",
  ")",
  "!",
  '"',
  "'",
  "<",
  "&",
  "|",
  "~",
  ":",
  ".",
  ",",
  "é",
  "—",
  "✅",
  "https://example.com/a?b=c",
  "mail@example.com",
];
const SEPARATORS = ["", " ", " ", " ", "  ", "\t", " \u00a0"];

const INLINE_MARKS = ["bold", "italic", "strike", "underline", "highlight"] as const;

function words(r: Random, max: number): string {
  const n = 1 + r.int(max);
  let out = r.chance(0.15) ? r.pick(SEPARATORS) : "";
  for (let i = 0; i < n; i++) {
    out += r.pick(TOKENS);
    if (i < n - 1 || r.chance(0.2)) out += r.pick(SEPARATORS) || " ";
  }
  return out;
}

function marksFor(r: Random): JSONContent["marks"] {
  if (r.chance(0.08)) return [{ type: "code" }];
  const marks: NonNullable<JSONContent["marks"]> = [];
  for (const type of INLINE_MARKS) if (r.chance(0.22)) marks.push({ type });
  if (r.chance(0.12)) {
    const href = r.pick(["https://example.com/x", "https://example.com/a_b(c)", "#anchor"]);
    marks.push({ type: "link", attrs: { href, title: r.chance(0.2) ? 'Ti"tle' : null } });
  }
  if (r.chance(0.12)) marks.push({ type: "comment", attrs: { id: `c${r.int(5)}` } });
  return marks.length > 0 ? marks : undefined;
}

/** Inline content: runs of text with random marks (often adjacent), and hard breaks. */
export function inlineContent(r: Random, maxRuns = 5): JSONContent[] {
  const runs = r.int(maxRuns + 1);
  const content: JSONContent[] = [];
  for (let i = 0; i < runs; i++) {
    if (r.chance(0.08)) {
      content.push({ type: "hardBreak" });
      continue;
    }
    const marks = marksFor(r);
    content.push({ type: "text", text: words(r, 4), ...(marks ? { marks } : {}) });
  }
  return content;
}

function paragraph(r: Random): JSONContent {
  const content = inlineContent(r);
  const align = r.chance(0.05) ? r.pick(["center", "right"]) : null;
  return {
    type: "paragraph",
    ...(align ? { attrs: { textAlign: align } } : {}),
    ...(content.length ? { content } : {}),
  };
}

type ListType = "bulletList" | "orderedList" | "taskList";

function listItem(r: Random, type: ListType, depth: number): JSONContent {
  const content: JSONContent[] = [paragraph(r)];
  // A second paragraph makes the list loose; a nested block nests.
  if (r.chance(0.2)) content.push(paragraph(r));
  if (depth < 2 && r.chance(0.2)) content.push(block(r, depth + 1, ["list"]));
  if (type === "taskList") {
    return { type: "taskItem", attrs: { checked: r.chance(0.5) }, content };
  }
  return { type: "listItem", content };
}

function list(r: Random, depth: number, type: ListType = r.pick(LIST_TYPES)): JSONContent {
  const items = 1 + r.int(4);
  const attrs: Record<string, unknown> = {};
  if (type !== "taskList") attrs.tight = r.chance(0.6);
  if (type === "orderedList") attrs.start = r.pick([1, 1, 1, 2, 3, 10, 99]);
  return {
    type,
    ...(Object.keys(attrs).length ? { attrs } : {}),
    content: Array.from({ length: items }, () => listItem(r, type, depth)),
  };
}

const LIST_TYPES: readonly ListType[] = ["bulletList", "orderedList", "taskList"];

function table(r: Random): JSONContent {
  const rows = 1 + r.int(3);
  const cols = 1 + r.int(3);
  const header = r.chance(0.8);
  const spanned = r.chance(0.1);
  return {
    type: "table",
    content: Array.from({ length: rows }, (_, row) => ({
      type: "tableRow",
      content: Array.from({ length: spanned && row === 0 ? 1 : cols }, () => ({
        type: header && row === 0 ? "tableHeader" : "tableCell",
        ...(spanned && row === 0 && cols > 1 ? { attrs: { colspan: cols } } : {}),
        // Two paragraphs in a cell make the table HTML, like a span does.
        content: r.chance(0.08) ? [paragraph(r), paragraph(r)] : [paragraph(r)],
      })),
    })),
  };
}

function codeBlock(r: Random): JSONContent {
  const lines = r.int(4);
  const text =
    Array.from({ length: lines }, () => words(r, 4)).join("\n") + (r.chance(0.2) ? "\n" : "");
  return {
    type: "codeBlock",
    attrs: { language: r.pick([null, "js", "bash", ""]) },
    ...(text ? { content: [{ type: "text", text }] } : {}),
  };
}

type BlockKind = "any" | "list";

/** One block; `depth` limits nesting in lists and quotes. */
export function block(r: Random, depth = 0, kinds: readonly BlockKind[] = ["any"]): JSONContent {
  if (kinds.includes("list") && !kinds.includes("any")) return list(r, depth);
  const roll = r.int(100);
  if (roll < 30) return paragraph(r);
  if (roll < 36) return { type: "paragraph" };
  if (roll < 44) {
    const content = inlineContent(r, 3);
    return {
      type: "heading",
      attrs: { level: 1 + r.int(6) },
      ...(content.length ? { content } : {}),
    };
  }
  if (roll < 64) return list(r, depth);
  if (roll < 70) return codeBlock(r);
  if (roll < 76 && depth < 2) {
    return {
      type: "blockquote",
      content: Array.from({ length: 1 + r.int(3) }, () => block(r, depth + 1)),
    };
  }
  if (roll < 82) return table(r);
  if (roll < 86) return { type: "horizontalRule" };
  if (roll < 92) {
    return {
      type: "image",
      attrs: {
        src: r.pick(["drive:fn-0123456789abcdef0123456789abcdef", "https://example.com/i.png"]),
        alt: r.chance(0.6) ? words(r, 2) : null,
        title: r.chance(0.2) ? "Image title" : null,
      },
    };
  }
  if (roll < 95) return { type: "pageBreak" };
  return paragraph(r);
}

/**
 * A document of 1 to `maxBlocks` top-level blocks. Runs of lists of one kind are common,
 * and an ordered list often continues the numbering of the one before it.
 */
export function generateDocument(r: Random, maxBlocks = 12): JSONContent {
  const count = 1 + r.int(maxBlocks);
  const content: JSONContent[] = [];
  for (let i = 0; i < count; i++) {
    const previous = content[content.length - 1];
    if (previous && /List$/.test(previous.type ?? "") && r.chance(0.5)) {
      const type = r.chance(0.7) ? (previous.type as ListType) : r.pick(LIST_TYPES);
      const next = list(r, 0, type);
      if (type === "orderedList" && previous.type === "orderedList" && r.chance(0.5)) {
        const start = Number(previous.attrs?.start ?? 1) + (previous.content?.length ?? 0);
        next.attrs = { ...next.attrs, start };
      }
      content.push(next);
    } else {
      content.push(block(r));
    }
  }
  return { type: "doc", content };
}

/** One edit, with every position stored, so a failing run replays exactly. */
export type EditStep =
  | { kind: "insertText"; at: number; text: string; marks?: JSONContent["marks"] }
  | { kind: "delete"; from: number; to: number }
  | { kind: "split"; at: number }
  | { kind: "join"; at: number; forward: boolean }
  | { kind: "toggleMark"; from: number; to: number; mark: string; attrs?: Record<string, unknown> }
  | { kind: "listType"; at: number; command: ListCommand }
  | { kind: "blockType"; at: number; command: BlockCommand }
  | { kind: "insertBlock"; at: number; block: JSONContent }
  | { kind: "deleteBlock"; index: number }
  | { kind: "moveBlock"; index: number; to: number };

const LIST_COMMANDS = [
  "toggleBulletList",
  "toggleOrderedList",
  "toggleTaskList",
  "sinkListItem",
  "liftListItem",
] as const;
type ListCommand = (typeof LIST_COMMANDS)[number];
const BLOCK_COMMANDS = [
  "setParagraph",
  "toggleHeading",
  "toggleCodeBlock",
  "toggleBlockquote",
] as const;
type BlockCommand = (typeof BLOCK_COMMANDS)[number];

export function generateEdit(r: Random, size: number, blocks: number): EditStep {
  const at = r.int(size + 1);
  const span = Math.min(size, at + 1 + r.int(12));
  switch (r.int(10)) {
    case 8:
      return { kind: "deleteBlock", index: r.int(blocks) };
    case 9:
      return { kind: "moveBlock", index: r.int(blocks), to: r.int(blocks) };
    case 0:
      return { kind: "insertText", at, text: words(r, 2), marks: marksFor(r) };
    case 1:
      return { kind: "delete", from: at, to: span };
    case 2:
      return { kind: "split", at };
    case 3:
      return { kind: "join", at, forward: r.chance(0.5) };
    case 4: {
      const mark = r.pick([...INLINE_MARKS, "code", "link", "comment"]);
      const attrs =
        mark === "link"
          ? { href: "https://example.com/e" }
          : mark === "comment"
            ? { id: `e${r.int(3)}` }
            : undefined;
      return { kind: "toggleMark", from: at, to: span, mark, attrs };
    }
    case 5:
      return { kind: "listType", at, command: r.pick(LIST_COMMANDS) };
    case 6:
      return { kind: "blockType", at, command: r.pick(BLOCK_COMMANDS) };
    default:
      return {
        kind: "insertBlock",
        at,
        block: r.chance(0.3) ? list(r, 0, "orderedList") : block(r),
      };
  }
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

/** The nearest position a text selection can use (not between two blocks, not in a table row). */
function near(editor: Editor, at: number): number {
  const { doc } = editor.state;
  return Selection.near(doc.resolve(clamp(at, doc.content.size))).from;
}

type Chain = Record<string, (...args: unknown[]) => Chain> & { run(): boolean };

/** Applies one edit. A command that does not apply at that position does nothing. */
export function applyEdit(editor: Editor, step: EditStep): void {
  const size = editor.state.doc.content.size;
  const chain = () => editor.chain() as unknown as Chain;
  try {
    switch (step.kind) {
      case "insertText":
        chain()
          .insertContentAt(clamp(step.at, size), {
            type: "text",
            text: step.text,
            ...(step.marks ? { marks: step.marks } : {}),
          })
          .run();
        return;
      case "delete": {
        const from = clamp(step.from, size);
        chain()
          .deleteRange({ from, to: Math.max(from, clamp(step.to, size)) })
          .run();
        return;
      }
      case "split":
        chain().setTextSelection(near(editor, step.at)).run();
        if (
          !editor.commands.splitListItem("listItem") &&
          !editor.commands.splitListItem("taskItem")
        )
          editor.commands.splitBlock();
        return;
      case "join":
        chain().setTextSelection(near(editor, step.at)).run();
        if (step.forward) editor.commands.joinForward();
        else editor.commands.joinBackward();
        return;
      case "toggleMark": {
        const from = near(editor, step.from);
        chain()
          .setTextSelection({ from, to: Math.max(from, near(editor, step.to)) })
          .toggleMark(step.mark, step.attrs ?? {})
          .run();
        return;
      }
      case "listType": {
        const chained = chain().setTextSelection(near(editor, step.at));
        const item = editor.state.doc.resolve(clamp(step.at, size));
        const itemType = [...Array(item.depth + 1).keys()]
          .map((d) => item.node(d).type.name)
          .find((name) => name === "taskItem")
          ? "taskItem"
          : "listItem";
        if (step.command === "sinkListItem" || step.command === "liftListItem")
          chained[step.command](itemType).run();
        else chained[step.command]().run();
        return;
      }
      case "blockType": {
        const chained = chain().setTextSelection(near(editor, step.at));
        if (step.command === "toggleHeading") chained.toggleHeading({ level: 2 }).run();
        else chained[step.command]().run();
        return;
      }
      case "insertBlock": {
        // At a boundary between top-level blocks.
        let at = 0;
        editor.state.doc.forEach((node, offset) => {
          if (offset <= step.at)
            at = offset + (offset + node.nodeSize <= step.at ? node.nodeSize : 0);
        });
        chain().insertContentAt(clamp(at, size), step.block).run();
        return;
      }
      case "deleteBlock":
      case "moveBlock": {
        const { doc } = editor.state;
        if (doc.childCount < 2) return;
        const index = step.index % doc.childCount;
        let from = 0;
        for (let i = 0; i < index; i++) from += doc.child(i).nodeSize;
        const node = doc.child(index);
        const tr = editor.state.tr.delete(from, from + node.nodeSize);
        if (step.kind === "moveBlock") {
          let to = 0;
          const target = step.to % tr.doc.childCount;
          for (let i = 0; i < target; i++) to += tr.doc.child(i).nodeSize;
          tr.insert(to, node);
        }
        editor.view.dispatch(tr);
        return;
      }
    }
  } catch {
    // A position a command cannot use (a gap, a non-text node): the edit is skipped.
  }
}
