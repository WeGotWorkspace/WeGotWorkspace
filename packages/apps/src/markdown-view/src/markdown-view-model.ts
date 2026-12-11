import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";

/**
 * Read-only Markdown, without an editor (#2787). The read-only editor turns Markdown into a
 * ProseMirror document (markdown-it → HTML → the editor schema) and draws that. This builds
 * the same document straight from markdown-it's tokens, so a list of messages costs a parse per
 * message instead of an editor per message.
 *
 * Only what chat and comment bodies hold is built here: paragraphs, line breaks, headings,
 * quotes, lists, code, links and the inline marks. Anything else (tables, images, task lists,
 * rules, raw HTML beyond the plain inline tags) returns null, and the caller draws that body
 * with the editor, so a rare body never renders differently.
 */

/** In the order of the editor schema: an earlier mark wraps a later one. */
export const MARKDOWN_MARK_TYPES = [
  "link",
  "bold",
  "code",
  "italic",
  "strike",
  "underline",
  "highlight",
] as const;

export type MarkdownMarkType = (typeof MARKDOWN_MARK_TYPES)[number];

export type MarkdownMark =
  | { type: "link"; href: string; title: string | null }
  | { type: Exclude<MarkdownMarkType, "link"> };

export type MarkdownInline =
  | { kind: "text"; text: string; marks: readonly MarkdownMark[] }
  | { kind: "break"; marks: readonly MarkdownMark[] };

export type MarkdownBlock =
  | { kind: "paragraph"; content: MarkdownInline[] }
  | { kind: "heading"; level: number; content: MarkdownInline[] }
  | { kind: "codeBlock"; language: string | null; text: string }
  | { kind: "blockquote"; content: MarkdownBlock[] }
  | { kind: "bulletList"; tight: boolean; items: MarkdownBlock[][] }
  | { kind: "orderedList"; tight: boolean; start: number; items: MarkdownBlock[][] };

// The editor's markdown setup (tiptap-markdown): raw HTML on, bare URLs are links.
let parser: MarkdownIt | null = null;
function markdownParser(): MarkdownIt {
  parser ??= new MarkdownIt({ html: true, linkify: true, breaks: false });
  return parser;
}

class Unsupported extends Error {}

const RANK = new Map<MarkdownMarkType, number>(MARKDOWN_MARK_TYPES.map((type, i) => [type, i]));

export function markdownMarksEqual(left: MarkdownMark, right: MarkdownMark): boolean {
  if (left.type !== right.type) return false;
  if (left.type === "link" && right.type === "link") {
    return left.href === right.href && left.title === right.title;
  }
  return true;
}

/** ProseMirror's `Mark.addToSet` for this schema: kept in rank order; code excludes the rest. */
function addMark(marks: readonly MarkdownMark[], mark: MarkdownMark): readonly MarkdownMark[] {
  if (marks.some((other) => other.type === "code")) return marks;
  if (mark.type === "code") return [mark];
  const rest = marks.filter((other) => other.type !== mark.type);
  const rank = RANK.get(mark.type) ?? 0;
  const at = rest.findIndex((other) => (RANK.get(other.type) ?? 0) > rank);
  return at < 0 ? [...rest, mark] : [...rest.slice(0, at), mark, ...rest.slice(at)];
}

// `isAllowedUri` from @tiptap/extension-link with its default protocols: a link the editor
// would drop (its text stays) is dropped here too.
// DOMPurify's whitespace class, as the link extension writes it.
/* eslint-disable no-control-regex -- the class starts at U+0000, as in the extension */
const UNICODE_WHITESPACE = new RegExp(
  "[\\u0000-\\u0020\\u00A0\\u1680\\u180E\\u2000-\\u2029\\u205F\\u3000]",
  "g",
);
/* eslint-enable no-control-regex */
const ALLOWED_URI =
  /^(?:(?:http|https|ftp|ftps|mailto|tel|callto|sms|cid|xmpp):|[^a-z]|[a-z0-9+.-]+(?:[^a-z+.\-:]|$))/i;

export function isAllowedMarkdownLink(href: string): boolean {
  return !href || ALLOWED_URI.test(href.replace(UNICODE_WHITESPACE, ""));
}

/** Inline HTML the editor reads as a mark; `span` carries nothing. */
const HTML_MARK_TAGS: Record<string, Exclude<MarkdownMarkType, "link"> | null> = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  s: "strike",
  del: "strike",
  strike: "strike",
  u: "underline",
  mark: "highlight",
  code: "code",
  span: null,
};

const HTML_TAG = /^<(\/?)([a-z][a-z0-9]*)\s*(\/?)>$/i;

type DomText = { text: string; marks: readonly MarkdownMark[]; afterElement: boolean };

/**
 * One textblock's inline tokens → its content, as the editor gets it from the DOM markdown-it
 * renders: text tokens that meet form one text node; a newline right after an element is
 * dropped (tiptap-markdown's `normalizeDOM`); whitespace collapses (ProseMirror's DOM parser).
 */
function inlineContent(tokens: readonly Token[]): MarkdownInline[] {
  const out: MarkdownInline[] = [];
  // Open marks, innermost last; each entry remembers how to close it.
  const stack: { close: string; mark: MarkdownMark | null }[] = [];
  let pending: DomText | null = null;
  let afterElement = false;
  let previousWasBreak = false;

  const marks = () => {
    let set: readonly MarkdownMark[] = [];
    for (const entry of stack) if (entry.mark) set = addMark(set, entry.mark);
    return set;
  };
  const flush = () => {
    if (!pending) return;
    let text = pending.text;
    if (pending.afterElement) text = text.replace(/^\n/, "");
    if (text !== "") {
      text = text.replace(/[ \t\r\n\f]+/g, " ");
      const before = out.at(-1);
      if (
        text.startsWith(" ") &&
        (!before ||
          previousWasBreak ||
          (before.kind === "text" && /[ \t\r\n\f]$/.test(before.text)))
      ) {
        text = text.slice(1);
      }
      if (text) out.push({ kind: "text", text, marks: pending.marks });
    }
    pending = null;
  };
  const appendText = (text: string) => {
    if (pending) {
      pending.text += text;
      return;
    }
    pending = { text, marks: marks(), afterElement };
  };
  // An element starts or ends: the text before it is one DOM text node.
  const element = () => {
    flush();
    previousWasBreak = false;
  };
  const open = (close: string, mark: MarkdownMark | null) => {
    element();
    afterElement = false;
    stack.push({ close, mark });
  };
  const close = (name: string) => {
    element();
    const top = stack.pop();
    if (!top || top.close !== name) throw new Unsupported(name);
    afterElement = true;
  };
  const lineBreak = () => {
    element();
    out.push({ kind: "break", marks: marks() });
    previousWasBreak = true;
    afterElement = true;
  };

  for (const token of tokens) {
    switch (token.type) {
      case "text":
        appendText(token.content);
        break;
      case "softbreak":
        appendText("\n");
        break;
      case "hardbreak":
        lineBreak();
        break;
      case "code_inline": {
        // `<code>` is an element: its text is its own DOM text node.
        open("code_inline", { type: "code" });
        appendText(token.content);
        close("code_inline");
        break;
      }
      case "strong_open":
        open("strong_close", { type: "bold" });
        break;
      case "em_open":
        open("em_close", { type: "italic" });
        break;
      case "s_open":
        open("s_close", { type: "strike" });
        break;
      case "link_open": {
        const href = token.attrGet("href") ?? "";
        const allowed = href !== "" && isAllowedMarkdownLink(href);
        open(
          "link_close",
          allowed ? { type: "link", href, title: token.attrGet("title") || null } : null,
        );
        break;
      }
      case "strong_close":
      case "em_close":
      case "s_close":
      case "link_close":
        close(token.type);
        break;
      case "html_inline": {
        const match = HTML_TAG.exec(token.content.trim());
        if (!match) throw new Unsupported(token.content);
        const [, closing, rawName, selfClosing] = match;
        const name = rawName!.toLowerCase();
        if (name === "br" && !closing) {
          lineBreak();
          break;
        }
        if (!(name in HTML_MARK_TAGS) || selfClosing) throw new Unsupported(token.content);
        const type = HTML_MARK_TAGS[name];
        if (closing) close(`</${name}>`);
        else open(`</${name}>`, type ? { type } : null);
        break;
      }
      default:
        // Images and anything a plugin adds.
        throw new Unsupported(token.type);
    }
  }
  flush();
  // An unclosed tag would carry on into the next block in the browser's HTML parser.
  if (stack.length > 0) throw new Unsupported("unclosed");
  // ProseMirror strips the textblock's trailing whitespace.
  const last = out.at(-1);
  if (last?.kind === "text") {
    const trimmed = last.text.replace(/[ \t\r\n\f]+$/, "");
    if (trimmed === "") out.pop();
    else out[out.length - 1] = { ...last, text: trimmed };
  }
  return out;
}

const TASK_ITEM = /^\[[ xX]\][ \u00A0]/;

class BlockReader {
  private index = 0;
  constructor(private readonly tokens: readonly Token[]) {}

  /** Blocks until `closeType` (or the end). */
  blocks(closeType: string | null): MarkdownBlock[] {
    const out: MarkdownBlock[] = [];
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index]!;
      if (closeType && token.type === closeType) {
        this.index += 1;
        return out;
      }
      out.push(this.block());
    }
    if (closeType) throw new Unsupported(`missing ${closeType}`);
    return out;
  }

  private inline(): MarkdownInline[] {
    const token = this.tokens[this.index]!;
    if (token.type !== "inline") throw new Unsupported(token.type);
    this.index += 1;
    return inlineContent(token.children ?? []);
  }

  private block(): MarkdownBlock {
    const token = this.tokens[this.index]!;
    switch (token.type) {
      case "paragraph_open": {
        this.index += 1;
        const content = this.inline();
        this.expect("paragraph_close");
        return { kind: "paragraph", content };
      }
      case "heading_open": {
        this.index += 1;
        const level = Number(token.tag.slice(1));
        const content = this.inline();
        this.expect("heading_close");
        return { kind: "heading", level, content };
      }
      case "fence":
      case "code_block": {
        this.index += 1;
        const info = token.type === "fence" ? token.info.trim() : "";
        const language = info ? markdownParser().utils.unescapeAll(info).split(/\s+/)[0]! : "";
        // tiptap-markdown drops the newline before `</code></pre>`.
        const text = token.content.replace(/\n$/, "").replace(/\r\n?/g, "\n");
        return { kind: "codeBlock", language: language || null, text };
      }
      case "blockquote_open": {
        this.index += 1;
        const content = this.blocks("blockquote_close");
        return { kind: "blockquote", content: content.length > 0 ? content : [emptyParagraph()] };
      }
      case "bullet_list_open":
      case "ordered_list_open": {
        const start = this.index;
        this.index += 1;
        const items: MarkdownBlock[][] = [];
        const closeType =
          token.type === "bullet_list_open" ? "bullet_list_close" : "ordered_list_close";
        while (this.tokens[this.index]?.type === "list_item_open") {
          this.index += 1;
          if (this.isTaskItem()) throw new Unsupported("task list");
          const content = this.blocks("list_item_close");
          // An empty item gets the paragraph a list item starts with. An item that starts with
          // something else is split up by the editor's parser: leave that to the editor.
          if (content.length === 0) content.push(emptyParagraph());
          else if (content[0]!.kind !== "paragraph") throw new Unsupported("list item");
          items.push(content);
        }
        this.expect(closeType);
        // The editor reads a list as tight when its HTML holds no `<p>` (nested lists count).
        const tight = !this.tokens
          .slice(start, this.index)
          .some((t) => t.type === "paragraph_open" && !t.hidden);
        if (token.type === "bullet_list_open") return { kind: "bulletList", tight, items };
        const startAttr = token.attrGet("start");
        return {
          kind: "orderedList",
          tight,
          start: startAttr == null ? 1 : Number(startAttr),
          items,
        };
      }
      default:
        // Tables, rules, raw HTML blocks.
        throw new Unsupported(token.type);
    }
  }

  private isTaskItem(): boolean {
    const paragraph = this.tokens[this.index];
    const inline = this.tokens[this.index + 1];
    return (
      paragraph?.type === "paragraph_open" &&
      inline?.type === "inline" &&
      TASK_ITEM.test(inline.content)
    );
  }

  private expect(type: string) {
    if (this.tokens[this.index]?.type !== type) throw new Unsupported(`expected ${type}`);
    this.index += 1;
  }
}

function emptyParagraph(): MarkdownBlock {
  return { kind: "paragraph", content: [] };
}

/**
 * The document the read-only editor would show for this Markdown, or null when the body holds
 * something only the editor draws (see the module comment).
 */
export function parseMarkdownDocument(markdown: string): MarkdownBlock[] | null {
  try {
    const blocks = new BlockReader(markdownParser().parse(markdown, {})).blocks(null);
    // The editor's trailing node: the document always ends with a paragraph.
    if (blocks.at(-1)?.kind !== "paragraph") blocks.push(emptyParagraph());
    return blocks;
  } catch (error) {
    if (error instanceof Unsupported) return null;
    throw error;
  }
}

function textblocks(blocks: readonly MarkdownBlock[]): MarkdownInline[][] {
  return blocks.flatMap((block) => {
    switch (block.kind) {
      case "paragraph":
      case "heading":
        return [block.content];
      case "codeBlock":
        return [];
      case "blockquote":
        return textblocks(block.content);
      case "bulletList":
      case "orderedList":
        return block.items.flatMap((item) => textblocks(item));
    }
  });
}

/**
 * Addresses of links that hold a line break. The editor starts a decorated link again after a
 * break; a reader that decorates such a link draws the body with the editor instead.
 */
export function markdownLinksWithBreaks(blocks: readonly MarkdownBlock[]): Set<string> {
  const hrefs = new Set<string>();
  for (const content of textblocks(blocks)) {
    for (const piece of content) {
      const link = piece.marks[0];
      if (piece.kind === "break" && link?.type === "link") hrefs.add(link.href);
    }
  }
  return hrefs;
}
