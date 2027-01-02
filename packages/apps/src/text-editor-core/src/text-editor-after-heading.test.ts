// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import {
  AFTER_HEADING_CLASS,
  FIRST_BLOCK_CLASS,
  markAfterHeadings,
} from "@/text-editor-core/src/text-editor-after-heading";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()));

function editorWith(content: string): Editor {
  const editor = new Editor({
    extensions: createTextEditorExtensions({ format: "markdown" }),
    content,
  });
  editors.push(editor);
  return editor;
}

/** The tag of each element that has the class, in document order. */
function marked(editor: Editor): string[] {
  return Array.from(
    editor.view.dom.querySelectorAll(`.${AFTER_HEADING_CLASS}`),
    (el) => el.tagName.toLowerCase() + (el.textContent ? `:${el.textContent.slice(0, 8)}` : ""),
  );
}

describe("TextEditorAfterHeading", () => {
  it("marks the block after each heading, nested ones too, and nothing else", () => {
    const editor = editorWith(
      "<h2>A</h2><p>one</p><p>two</p><h3>B</h3><ul><li><p>item</p></li></ul>" +
        "<blockquote><h4>C</h4><pre><code>code</code></pre></blockquote><h2>D</h2><h3>E</h3>",
    );
    expect(marked(editor)).toEqual(["p:one", "ul:item", "pre:code"]);
  });

  it("follows edits: a new heading marks its next block, a removed one unmarks it", () => {
    const editor = editorWith("<p>one</p><p>two</p><p>three</p>");
    expect(marked(editor)).toEqual([]);
    // Turn "two" into a heading: "three" follows it now.
    editor.chain().setTextSelection(6).setNode("heading", { level: 2 }).run();
    expect(marked(editor)).toEqual(["p:three"]);
    // Insert a heading before "one".
    editor.chain().insertContentAt(0, "<h1>top</h1>").run();
    expect(marked(editor)).toEqual(["p:one", "p:three"]);
    // And back to a paragraph.
    editor.chain().setTextSelection(1).setNode("paragraph").run();
    expect(marked(editor)).toEqual(["p:three"]);
  });

  it("after any series of edits, matches marking the whole document again", () => {
    const editor = editorWith(
      Array.from({ length: 30 }, (_, i) => (i % 4 === 0 ? `<h2>h${i}</h2>` : `<p>p${i}</p>`)).join(
        "",
      ),
    );
    const fresh = () => {
      const copy = editor.view.dom.cloneNode(true) as HTMLElement;
      copy
        .querySelectorAll(`.${AFTER_HEADING_CLASS}`)
        .forEach((el) => el.classList.remove(AFTER_HEADING_CLASS));
      markAfterHeadings(copy);
      return Array.from(copy.querySelectorAll(`.${AFTER_HEADING_CLASS}`), (el) => el.textContent);
    };
    const now = () =>
      Array.from(
        editor.view.dom.querySelectorAll(`.${AFTER_HEADING_CLASS}`),
        (el) => el.textContent,
      );
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let step = 0; step < 60; step++) {
      const size = editor.state.doc.content.size;
      const at = 1 + random(Math.max(1, size - 2));
      const kind = random(4);
      const chain = editor.chain().setTextSelection(Math.min(at, size - 1));
      if (kind === 0) chain.setNode("heading", { level: 2 }).run();
      else if (kind === 1) chain.setNode("paragraph").run();
      else if (kind === 2) chain.splitBlock().run();
      else
        chain.deleteRange({ from: Math.min(at, size - 1), to: Math.min(at + 8, size - 1) }).run();
      expect(now(), `step ${step}`).toEqual(fresh());
    }
  });

  it("marks the document's first block, whatever comes first after an edit", () => {
    const editor = editorWith("<p>one</p><p>two</p>");
    const first = () =>
      Array.from(editor.view.dom.querySelectorAll(`.${FIRST_BLOCK_CLASS}`), (el) => el.textContent);
    expect(first()).toEqual(["one"]);
    editor.chain().insertContentAt(0, "<h2>top</h2>").run();
    expect(first()).toEqual(["top"]);
    // Delete the heading: "one" is first again.
    editor
      .chain()
      .deleteRange({ from: 0, to: editor.state.doc.child(0).nodeSize })
      .run();
    expect(first()).toEqual(["one"]);
  });

  it("marks blocks drawn without an editor the same way", () => {
    const root = document.createElement("div");
    root.innerHTML =
      "<h2>A</h2><p>one</p><p>two</p><blockquote><h3>B</h3><ol><li>x</li></ol></blockquote>";
    markAfterHeadings(root);
    expect(
      Array.from(root.querySelectorAll(`.${AFTER_HEADING_CLASS}`), (el) => el.tagName),
    ).toEqual(["P", "OL"]);
  });
});
