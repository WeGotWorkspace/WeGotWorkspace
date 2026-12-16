/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions, type TextEditorFeature } from "../text-editor-extensions";
import { DocsTrackChangesExtension } from "../text-editor-track-changes-marks";
import { MARKDOWN_CORPUS, PASTE_CORPUS } from "./text-editor-markdown-corpus";
import {
  destroyGoldenEditors,
  goldenJson,
  loadAndSaveCorpus,
  pasteCorpus,
} from "./text-editor-markdown-golden-harness";

/**
 * Golden Markdown round trip. The fixtures were written by the Markdown library Docs and Notes
 * saved with when this test was added; every later library must give the same bytes, or stored
 * documents change on their next save and collaborative copies stop matching. Do not update a
 * fixture to make a change pass: a difference is a product decision.
 */

const A4 = { format: "a4", orientation: "portrait", layout: "pages" } as const;
const BASIC: readonly TextEditorFeature[] = ["bold", "italic", "link"];
const RICH: readonly TextEditorFeature[] = [
  ...BASIC,
  "code",
  "bulletList",
  "orderedList",
  "blockquote",
  "codeBlock",
];

/** The editor sets that save Markdown, as the app builds them. */
const SETS = {
  // Docs and Notes: the collab content editor's schema (suggestion marks included).
  docs: () => [...createTextEditorExtensions({ format: "markdown" }), DocsTrackChangesExtension],
  // Docs with on-screen pages: decorations only, the Markdown must not see them.
  "docs-paged": () => [
    ...createTextEditorExtensions({ format: "markdown", pagination: { setup: A4, enabled: true } }),
    DocsTrackChangesExtension,
  ],
  // Comment and chat bodies as read (links on), and a stored chat message opened for editing.
  "full-linkify": () =>
    createTextEditorExtensions({ format: "markdown", links: { linkify: true, openOnClick: true } }),
  "full-linkify-no-html-break": () =>
    createTextEditorExtensions({
      format: "markdown",
      links: { linkify: true, openOnClick: false },
      hardBreakHtml: false,
    }),
  // New comments and chat messages: the allow-list, no raw HTML.
  "restricted-basic": () => createTextEditorExtensions({ format: "markdown", allow: BASIC }),
  "restricted-rich": () => createTextEditorExtensions({ format: "markdown", allow: RICH }),
} as const;

afterEach(() => {
  destroyGoldenEditors();
  document.head.querySelectorAll("style[data-rm-pagination-style]").forEach((s) => s.remove());
});

describe("Markdown golden round trip", () => {
  for (const [set, extensions] of Object.entries(SETS)) {
    it(`${set}: stored Markdown saves back byte for byte`, async () => {
      const entries = loadAndSaveCorpus(extensions, MARKDOWN_CORPUS, { copy: set === "docs" });
      await expect(goldenJson(entries)).toMatchFileSnapshot(`./fixtures/${set}.load-save.json`);
    });

    it(`${set}: pasted Markdown text`, async () => {
      const entries = pasteCorpus(extensions, PASTE_CORPUS);
      await expect(goldenJson(entries)).toMatchFileSnapshot(`./fixtures/${set}.paste.json`);
    });
  }
});

describe("restricted editor and raw HTML", () => {
  it("does not render HTML in pasted Markdown: tags stay text, no image, no script", () => {
    for (const set of ["restricted-basic", "restricted-rich"] as const) {
      const { "paste-html": pasted } = pasteCorpus(SETS[set], PASTE_CORPUS);
      const doc = JSON.stringify(pasted.doc);
      expect(doc).not.toContain('"type":"image"');
      expect(doc).not.toContain('"type":"heading"');
      // The tags survive only as literal text.
      expect(doc).toContain("<b>bold tag</b>");
      expect(doc).toContain("<script>");
      expect(doc).toContain('"type":"bold"');
    }
  });

  it("drops HTML formatting from stored Markdown the allow-list excludes", () => {
    const { "html-inline-and-block": loaded } = loadAndSaveCorpus(
      SETS["restricted-rich"],
      MARKDOWN_CORPUS,
    );
    const doc = JSON.stringify(loaded.doc);
    expect(doc).not.toContain('"type":"image"');
    expect(doc).not.toContain('"type":"heading"');
    expect(doc).not.toContain("textAlign");
  });
});
