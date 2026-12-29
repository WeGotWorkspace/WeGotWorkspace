/** @vitest-environment jsdom */
import { Editor, Node, type Extensions, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readContentFromYDoc } from "@/text-editor-core/docs-collab/docs-collab-editor-surface";
import { getTextEditorContent, setTextEditorContent } from "./text-editor-content";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { serializeMarkdownByBlock, takeMarkdownBlockStats } from "./text-editor-markdown-blocks";
import { DocsTrackChangesExtension } from "./text-editor-track-changes-marks";
import { MARKDOWN_CORPUS, PASTE_CORPUS } from "./markdown-golden/text-editor-markdown-corpus";

/**
 * The per-block Markdown serialiser (#3306) must give the bytes of the library's
 * whole-document conversion, on every document and after every edit. Each check compares
 * the two on the same editor, and fails if the per-block path fell back to the whole
 * document (that would hide a mismatch behind correct bytes and lose the speed-up).
 */

const SETS: Record<string, () => Extensions> = {
  docs: () => [...createTextEditorExtensions({ format: "markdown" }), DocsTrackChangesExtension],
  "full-linkify": () =>
    createTextEditorExtensions({ format: "markdown", links: { linkify: true, openOnClick: true } }),
  "full-linkify-no-html-break": () =>
    createTextEditorExtensions({
      format: "markdown",
      links: { linkify: true, openOnClick: false },
      hardBreakHtml: false,
    }),
  "restricted-basic": () =>
    createTextEditorExtensions({ format: "markdown", allow: ["bold", "italic", "link"] }),
  "restricted-rich": () =>
    createTextEditorExtensions({
      format: "markdown",
      allow: [
        "bold",
        "italic",
        "link",
        "code",
        "bulletList",
        "orderedList",
        "blockquote",
        "codeBlock",
      ],
    }),
};

const editors: Editor[] = [];
const ydocs: Y.Doc[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const ydoc of ydocs.splice(0)) ydoc.destroy();
});

function make(extensions: Extensions, content: string | JSONContent = ""): Editor {
  const editor = new Editor({ extensions, content: "" });
  editors.push(editor);
  if (typeof content === "string") setTextEditorContent(editor, content, "markdown");
  else editor.commands.setContent(content, { emitUpdate: false });
  return editor;
}

/** The Docs and Notes body editor: bound to a Y.Doc, suggestion marks included. */
function makeCollab(markdown: string): { editor: Editor; ydoc: Y.Doc } {
  const ydoc = new Y.Doc();
  ydocs.push(ydoc);
  const editor = new Editor({
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false, hardBreak: false }),
      Collaboration.configure({ document: ydoc }),
      ...createTextEditorExtensions({ format: "markdown" }).filter(
        (ext) => ext.name !== "starterKit",
      ),
      DocsTrackChangesExtension,
    ],
  });
  editors.push(editor);
  setTextEditorContent(editor, markdown, "markdown");
  return { editor, ydoc };
}

function wholeDocument(editor: Editor): string {
  return (
    editor.storage as unknown as { markdown: { getMarkdown: () => string } }
  ).markdown.getMarkdown();
}

/** Per-block bytes equal the whole-document bytes, without a fallback; the bytes. */
function expectSameBytes(editor: Editor): string {
  takeMarkdownBlockStats();
  const blocks = serializeMarkdownByBlock(editor);
  const stats = takeMarkdownBlockStats();
  const whole = wholeDocument(editor);
  expect(blocks).toBe(whole);
  expect(stats.wholeDocument).toBe(0);
  return whole;
}

/** Blocks rendered by one conversion (bytes checked as well). */
function renderedBy(editor: Editor): number {
  takeMarkdownBlockStats();
  const blocks = serializeMarkdownByBlock(editor);
  const { rendered, wholeDocument: fallbacks } = takeMarkdownBlockStats();
  expect(fallbacks).toBe(0);
  expect(blocks).toBe(wholeDocument(editor));
  return rendered;
}

const text = (value: string, marks?: string[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks: marks.map((type) => ({ type })) } : {}),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const emptyParagraph: JSONContent = { type: "paragraph" };
const item = (value: string): JSONContent => ({
  type: "listItem",
  content: [paragraph(text(value))],
});
const list = (type: "bulletList" | "orderedList", ...values: string[]): JSONContent => ({
  type,
  content: values.map(item),
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

type RangeState = {
  out: string;
  inlines: { start?: number; end?: number; delimiter: string }[];
  write: (text: string) => void;
};

/**
 * A block that is not closed and leaves a finished mark range for a later render to trim,
 * as no rule in the library does today. That trim would read the next block's first
 * character, so the per-block join must not be used.
 */
const LeftoverRange = Node.create({
  name: "leftoverRange",
  group: "block",
  atom: true,
  renderHTML: () => ["div"],
  addStorage() {
    return {
      markdown: {
        serialize(state: RangeState) {
          state.write("x* y *z");
          const end = state.out.length;
          state.inlines.push(
            { start: end - 6, end: end - 1, delimiter: "*" },
            { start: end - 6, end: end - 1, delimiter: "*" },
          );
        },
      },
    };
  },
});

/**
 * Bold that tiptap-markdown must move (`a**"b"**` cannot open there), then italic right
 * after it. The bold range is still on the library's stack when the block ends; the next
 * block's first render trims it, and nothing does when the block is the last one.
 */
const unevenMarks = paragraph(text("a"), text('"b"', ["bold"]), text("c", ["italic"]));

describe("per-block Markdown: same bytes as the whole document", () => {
  for (const [set, extensions] of Object.entries(SETS)) {
    it(`${set}: every golden corpus case`, () => {
      for (const { name, markdown } of [...MARKDOWN_CORPUS, ...PASTE_CORPUS]) {
        const editor = make(extensions(), markdown);
        expect(serializeMarkdownByBlock(editor), name).toBe(wholeDocument(editor));
        expect(takeMarkdownBlockStats().wholeDocument, name).toBe(0);
      }
    });
  }

  it("joins lists: tight and loose, same kind side by side, ordered delimiters alternate", () => {
    const editor = make(
      SETS.docs(),
      doc(
        list("bulletList", "a", "b"),
        list("bulletList", "c"),
        list("orderedList", "one", "two"),
        list("orderedList", "three"),
        list("orderedList", "four"),
        list("bulletList", "e"),
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [paragraph(text("loose")), paragraph(text("second"))] },
            item("next"),
          ],
        },
        list("bulletList", "after loose"),
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [paragraph(text("task"))],
            },
          ],
        },
        list("bulletList", "after task"),
        paragraph(text("end")),
      ),
    );
    const markdown = expectSameBytes(editor);
    expect(markdown).toContain("- b\n\n\n- c");
    expect(markdown).toContain("1. one\n2. two\n\n\n1) three\n\n\n1. four");
  });

  it("joins tables and code blocks next to each other and to lists", () => {
    const table = (cell: string): JSONContent => ({
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [paragraph(text(cell))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [paragraph(text("1"))] }] },
      ],
    });
    const spanned: JSONContent = {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              attrs: { colspan: 2 },
              content: [paragraph(text("html table"))],
            },
          ],
        },
      ],
    };
    const code = (value: string): JSONContent => ({
      type: "codeBlock",
      attrs: { language: "js" },
      content: [text(value)],
    });
    const editor = make(
      SETS.docs(),
      doc(
        table("a"),
        table("b"),
        code("x\n"),
        code("y"),
        list("bulletList", "item"),
        code("z"),
        spanned,
        table("c"),
        { type: "pageBreak" },
        paragraph(text("end")),
      ),
    );
    expectSameBytes(editor);
  });

  it("marks at block edges: a mark at offset 0, nested marks closing a block, moved delimiters", () => {
    const editor = make(
      SETS.docs(),
      doc(
        // The first range starts at offset 0, which tiptap-markdown never trims.
        paragraph(text('"x"', ["bold"]), text("y and "), text("z", ["italic"])),
        unevenMarks,
        // Bold and italic closing together leave a range the library never trims.
        paragraph(text("both", ["bold", "italic"])),
        unevenMarks,
        emptyParagraph,
        paragraph(text("a"), text("both", ["bold", "italic"])),
        list("bulletList", "one", "two", "three"),
        unevenMarks,
        { type: "heading", attrs: { level: 2 }, content: [text("heading", ["bold"])] },
        paragraph(text("!"), text("link", [])),
        unevenMarks,
      ),
    );
    expectSameBytes(editor);
  });

  it("trims a range left over in one block when the next block renders, as the library does", () => {
    const followed = make(SETS.docs(), doc(unevenMarks, paragraph(text("next"))));
    const last = make(SETS.docs(), doc(unevenMarks));
    const asFirst = expectSameBytes(followed).split("\n\n")[0];
    const asLast = expectSameBytes(last);
    // The same paragraph saves differently as the last block; the join reproduces both.
    expect(asFirst).not.toBe(asLast);
  });

  it("falls back to the whole document when a block leaves a range for a later render to trim", () => {
    const editor = make(
      [...SETS.docs(), LeftoverRange],
      doc(paragraph(text("before")), { type: "leftoverRange" }, paragraph(text("after"))),
    );
    takeMarkdownBlockStats();
    expect(serializeMarkdownByBlock(editor)).toBe(wholeDocument(editor));
    expect(takeMarkdownBlockStats().wholeDocument).toBe(1);
  });

  it("keeps the same bytes after edits, re-rendering only the edited blocks", () => {
    const editor = make(SETS.docs(), longDocumentMarkdown(20));
    expectSameBytes(editor);
    const middle = Math.floor(editor.state.doc.content.size / 2);

    editor.commands.insertContentAt(middle, "x");
    expect(renderedBy(editor)).toBeLessThanOrEqual(2);
    expect(renderedBy(editor)).toBe(0);

    editor.commands.setTextSelection(middle);
    editor.commands.splitBlock();
    expect(renderedBy(editor)).toBeLessThanOrEqual(3);

    editor.commands.joinBackward();
    expectSameBytes(editor);

    // An ordered list above another one flips the next list's delimiter.
    editor.commands.insertContentAt(0, list("orderedList", "new first"));
    expectSameBytes(editor);
    editor.commands.insertContentAt(0, list("orderedList", "newer first"));
    expectSameBytes(editor);

    // Deleting the block between two lists of the same kind makes them adjacent.
    const at = editor.state.doc.child(0).nodeSize;
    editor.commands.insertContentAt(at, paragraph(text("between")));
    expectSameBytes(editor);
    const between = editor.state.doc.child(1);
    editor.commands.deleteRange({ from: at, to: at + between.nodeSize });
    expectSameBytes(editor);

    editor.commands.insertContentAt(middle, unevenMarks);
    expectSameBytes(editor);
    editor.commands.setTextSelection(middle + 2);
    editor.commands.toggleHeading({ level: 3 });
    expectSameBytes(editor);
  });

  it("renumbers the delimiter of an unchanged ordered list when a list above it goes or comes", () => {
    const editor = make(
      SETS.docs(),
      doc(
        list("orderedList", "one"),
        list("orderedList", "two"),
        list("orderedList", "three"),
        list("orderedList", "four"),
      ),
    );
    expect(expectSameBytes(editor)).toBe("1. one\n\n\n1) two\n\n\n1. three\n\n\n1) four");
    // The third and fourth lists keep their node and the node before them, but not their place in the run.
    editor.commands.deleteRange({ from: 0, to: editor.state.doc.child(0).nodeSize });
    expect(expectSameBytes(editor)).toBe("1. two\n\n\n1) three\n\n\n1. four");
    editor.commands.insertContentAt(0, list("orderedList", "zero"));
    expect(expectSameBytes(editor)).toBe("1. zero\n\n\n1) two\n\n\n1. three\n\n\n1) four");
  });

  it("a long document: same bytes, and one key re-renders at most two blocks", () => {
    const { editor, ydoc } = makeCollab(longDocumentMarkdown(60));
    expectSameBytes(editor);
    const middle = Math.floor(editor.state.doc.content.size / 2);
    editor.commands.insertContentAt(middle, "x");
    expect(renderedBy(editor)).toBeLessThanOrEqual(2);
    // The save and offline path: a copy of the Y.Doc in a fresh editor.
    expect(readContentFromYDoc(ydoc)).toBe(wholeDocument(editor));
    expect(getTextEditorContent(editor, "markdown")).toBe(wholeDocument(editor));
  });

  it("a long note: same bytes, and one key re-renders at most two blocks", () => {
    const { editor, ydoc } = makeCollab(longNoteMarkdown(200));
    expectSameBytes(editor);
    const middle = Math.floor(editor.state.doc.content.size / 2);
    editor.commands.insertContentAt(middle, "x");
    expect(renderedBy(editor)).toBeLessThanOrEqual(2);
    expect(readContentFromYDoc(ydoc)).toBe(wholeDocument(editor));
    expect(getTextEditorContent(editor, "markdown")).toBe(wholeDocument(editor));
  });

  it("returns null without a Markdown serializer", () => {
    const editor = make(createTextEditorExtensions({ format: "html" }));
    expect(serializeMarkdownByBlock(editor)).toBeNull();
  });
});

/** Book-shaped Markdown: chapters of prose with marks, lists, a table, code and a quote. */
function longDocumentMarkdown(chapters: number): string {
  const out: string[] = [];
  for (let c = 1; c <= chapters; c++) {
    out.push(`# Chapter ${c}`, "");
    for (let p = 0; p < 4; p++) {
      out.push(
        `Paragraph ${p} of chapter ${c} has **bold**, *italic*, ~~struck~~ and \`code\`, a [link](https://example.com/${c}) and a__b__c.`,
        "",
      );
    }
    out.push("- point one", "- point **two**", "", "1. first", "2. second", "");
    out.push("| Name | Value |", "| --- | --- |", `| row ${c} | *${c}* |`, "");
    out.push("```ts", `const chapter = ${c};`, "```", "", `> A quote in chapter ${c}.`, "");
  }
  return out.join("\n");
}

/** Note-shaped Markdown: short lines, checklists and bullets, some marks. */
function longNoteMarkdown(sections: number): string {
  const out: string[] = [];
  for (let s = 1; s <= sections; s++) {
    out.push(`## ${s}. Errands`, "");
    out.push(`- [ ] buy **milk** ${s}`, `- [x] call *Ada*`, "");
    out.push(`Remember the ${s}th thing, see https://example.com/${s}`, "");
    out.push("- idea", "- another idea", "");
  }
  return out.join("\n");
}
