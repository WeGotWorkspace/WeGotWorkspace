/** @vitest-environment jsdom */
import { Editor } from "@tiptap/react";
import "@/text-editor-core/src/text-editor-track-changes-augmentation";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { countWords } from "@/docs-core/src/collab/docs-collab-workspace-utils";
import { parseMarkdownOutline } from "@/docs-core/src/docs-outline";
import { DocsTextStatsCache, type DocsTextStats } from "@/docs-core/src/docs-text-stats";
import { docsSourceParts, useDocsTextStats } from "@/docs-core/src/use-docs-text-stats";
import { applyContentSeedToYDoc } from "@/text-editor-core/docs-collab/docs-collab-editor-surface";
import {
  MARKDOWN_CORPUS,
  PASTE_CORPUS,
} from "@/text-editor-core/src/markdown-golden/text-editor-markdown-corpus";
import { createCollaborativeTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import {
  editorHasPendingTrackChanges,
  getAcceptedTextEditorContent,
} from "@/text-editor-core/src/text-editor-track-changes";

/**
 * The Docs footer counts and outline are read per block (#3308 follow-up). They must be the
 * numbers the shell showed before, read from the whole saved text: `countWords(text)`,
 * `text.length` and `parseMarkdownOutline(text)`. Every check below compares the two.
 */

/** What the Docs shell computed before: the whole accepted text, read in one go. */
function wholeTextStats(text: string, withOutline = true): DocsTextStats {
  return {
    wordCount: countWords(text),
    characterCount: text.length,
    outline: withOutline ? parseMarkdownOutline(text) : [],
  };
}

/** A deterministic pseudo-random sequence, so a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** The text cut at random places, empty parts included. */
function cut(text: string, next: () => number, cuts: number): string[] {
  const points = Array.from({ length: cuts }, () => Math.floor(next() * (text.length + 1)));
  points.sort((a, b) => a - b);
  const parts: string[] = [];
  let at = 0;
  for (const point of points) {
    parts.push(text.slice(at, point));
    at = point;
  }
  parts.push(text.slice(at));
  return parts;
}

const TRICKY = [
  "",
  " ",
  "\n",
  "\n\n\n",
  "word",
  "  two  words  ",
  "# Title",
  "#   Spaced title  #  ",
  "####### seven is not a heading",
  "#no-space",
  "#\tTab title\n",
  "## *Bold* `code` [link](x) ~~gone~~\n\ntext",
  "a b c﻿d e　f",
  "\n\n# One\n\n## Two\n\n### Three\n\nend",
  "- list\n- # not at line start\n\n#   \n\n# ##\n",
  "```\n# inside a fence counts, as in the whole-text reader\n```",
];

const CORPUS = [...MARKDOWN_CORPUS, ...PASTE_CORPUS].map((entry) => entry.markdown);

describe("DocsTextStatsCache: same numbers as the whole text", () => {
  it("reads every corpus and edge case cut at random places like the whole text", () => {
    const next = random(3308);
    for (const text of [...TRICKY, ...CORPUS]) {
      for (let round = 0; round < 25; round++) {
        const cuts = Math.floor(next() * 12);
        const parts = cut(text, next, cuts);
        for (const withOutline of [true, false]) {
          const stats = new DocsTextStatsCache().read(parts, withOutline);
          expect(stats, JSON.stringify(parts)).toEqual(wholeTextStats(text, withOutline));
        }
      }
    }
  });

  it("joins a word and a heading line that run across parts", () => {
    const cache = new DocsTextStatsCache();
    expect(cache.read(["intro wo", "rd\n# Hea", "ding", " end\n", "x"], true)).toEqual(
      wholeTextStats("intro word\n# Heading end\nx"),
    );
    expect(cache.read(["# A\n\n", "", "", "## B"], true)).toEqual(wholeTextStats("# A\n\n## B"));
    expect(cache.read([], true)).toEqual(wholeTextStats(""));
  });

  it("gives the right numbers when the same parts come back in another order", () => {
    const cache = new DocsTextStatsCache();
    const parts = ["# One", "\n\ntwo words", "\n\n## Three", "four"];
    expect(cache.read(parts, true)).toEqual(wholeTextStats(parts.join("")));
    const reordered = [parts[3], parts[1], parts[0], parts[2]];
    expect(cache.read(reordered, true)).toEqual(wholeTextStats(reordered.join("")));
  });
});

const editors: Editor[] = [];

beforeEach(() => {
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
});

afterEach(() => {
  vi.useRealTimers();
  for (const editor of editors.splice(0)) editor.destroy();
});

/** The Docs body editor, bound to a Y.Doc with suggestion marks, seeded from Markdown. */
function docsEditor(markdown: string): Editor {
  const ydoc = new Y.Doc();
  applyContentSeedToYDoc(ydoc, markdown, "markdown");
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createCollaborativeTextEditorExtensions({
      document: ydoc,
      awareness: new Awareness(ydoc),
      trackChangesUserKey: crypto.randomUUID(),
      user: { name: "Ada", color: "#123456" },
      format: "markdown",
    }),
  });
  editors.push(editor);
  return editor;
}

function bookMarkdown(chapters: number): string {
  const out: string[] = [];
  for (let c = 1; c <= chapters; c++) {
    out.push(`# Chapter ${c}`, "");
    for (let p = 0; p < 4; p++) {
      out.push(
        `Paragraph ${p} of chapter ${c} has **bold**, *italic*, \`code\` and a [link](https://example.com/${c}).`,
        "",
      );
    }
    out.push(`## Section ${c}.1 *in italics*`, "", "- point one", "- point **two**", "");
    out.push("```ts", `# not a heading but read as one, ${c}`, "```", "", `> Quote ${c}.`, "");
  }
  return out.join("\n");
}

/** The editor's stats read per block equal the whole accepted text's. */
function expectSameAsWhole(editor: Editor, cache: DocsTextStatsCache): void {
  const whole = getAcceptedTextEditorContent(editor, "markdown");
  expect(docsSourceParts(editor, "markdown").join("")).toBe(whole);
  expect(cache.read(docsSourceParts(editor, "markdown"), true)).toEqual(wholeTextStats(whole));
}

describe("Docs editor: per-block stats equal the whole text's", () => {
  it("every corpus case, loaded into the Docs editor", () => {
    for (const markdown of CORPUS) {
      const editor = docsEditor(markdown);
      expectSameAsWhole(editor, new DocsTextStatsCache());
    }
  });

  it("a book: after typing, splitting, joining, a new heading and a deletion across blocks", () => {
    const editor = docsEditor(bookMarkdown(30));
    const cache = new DocsTextStatsCache();
    expectSameAsWhole(editor, cache);
    // Read per block, not as one whole-document part.
    expect(docsSourceParts(editor, "markdown")).toHaveLength(editor.state.doc.childCount);
    const middle = Math.floor(editor.state.doc.content.size / 2);
    editor.commands.insertContentAt(middle, "x");
    expectSameAsWhole(editor, cache);
    editor.commands.insertContentAt(middle, " two words ");
    expectSameAsWhole(editor, cache);
    editor.chain().setTextSelection(middle).splitBlock().run();
    expectSameAsWhole(editor, cache);
    editor.chain().setTextSelection(middle).toggleHeading({ level: 2 }).run();
    expectSameAsWhole(editor, cache);
    editor.commands.joinBackward();
    expectSameAsWhole(editor, cache);
    editor.commands.deleteRange({ from: 10, to: middle });
    expectSameAsWhole(editor, cache);
    editor.commands.clearContent();
    expectSameAsWhole(editor, cache);
  });

  it("a pending suggestion: reads the accepted text whole, as before", () => {
    const editor = docsEditor("# Title\n\nHello world");
    editor.commands.setSuggestMode();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    const view = editor.view;
    const { from, to } = view.state.selection;
    view.someProp("handleTextInput", (handler) =>
      (handler as (v: typeof view, f: number, t: number, s: string) => boolean)(
        view,
        from,
        to,
        " brave new",
      ),
    );
    expect(editorHasPendingTrackChanges(editor)).toBe(true);
    expect(docsSourceParts(editor, "markdown")).toEqual([
      getAcceptedTextEditorContent(editor, "markdown"),
    ]);
    expectSameAsWhole(editor, new DocsTextStatsCache());
  });
});

describe("useDocsTextStats", () => {
  it("shows the whole text's numbers, and again after edits once the burst ends", () => {
    vi.useFakeTimers();
    const editor = docsEditor(bookMarkdown(3));
    const { result } = renderHook(() => useDocsTextStats(editor, "markdown", true));
    const whole = () => wholeTextStats(getAcceptedTextEditorContent(editor, "markdown"));
    expect(result.current.stats).toEqual(whole());

    act(() => {
      editor.commands.insertContentAt(5, "more words here ");
      editor.commands.insertContentAt(5, "and some ");
    });
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(result.current.stats).toEqual(whole());
  });

  it("keeps the outline object while the headings stay the same", () => {
    vi.useFakeTimers();
    const editor = docsEditor(bookMarkdown(2));
    const { result } = renderHook(() => useDocsTextStats(editor, "markdown", true));
    const before = result.current.stats.outline;
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size - 2, " tail");
      vi.runOnlyPendingTimers();
    });
    expect(result.current.stats.outline).toBe(before);
    expect(result.current.stats.characterCount).toBe(
      getAcceptedTextEditorContent(editor, "markdown").length,
    );
  });

  it("is empty without an editor and leaves the outline out when it is off", () => {
    const { result, rerender } = renderHook(
      ({ editor }: { editor: Editor | null }) => useDocsTextStats(editor, "markdown", false),
      { initialProps: { editor: null as Editor | null } },
    );
    expect(result.current.stats).toEqual({ wordCount: 0, characterCount: 0, outline: [] });
    const editor = docsEditor("# Title\n\nbody text");
    rerender({ editor });
    expect(result.current.stats).toEqual(
      wholeTextStats(getAcceptedTextEditorContent(editor, "markdown"), false),
    );
  });
});
