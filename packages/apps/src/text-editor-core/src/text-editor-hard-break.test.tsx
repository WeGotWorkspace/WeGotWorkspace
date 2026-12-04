/** @vitest-environment jsdom */
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { getTextEditorContent, setTextEditorContent } from "./text-editor-content";

const editors: Editor[] = [];
function make() {
  const editor = new Editor({
    extensions: createTextEditorExtensions({ format: "markdown" }),
    content: "",
  });
  editors.push(editor);
  return editor;
}
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

/** Load markdown, save it back, load that: the document must not change shape. */
function roundTrip(editor: Editor, markdown: string) {
  setTextEditorContent(editor, markdown, "markdown");
  const saved = getTextEditorContent(editor, "markdown");
  const html = editor.getHTML();
  setTextEditorContent(editor, saved, "markdown");
  return { saved, html, reloaded: editor.getHTML() };
}

describe("soft newline (Shift+Enter) round trip", () => {
  it("keeps one break between two lines", () => {
    const r = roundTrip(make(), "a\\\nb");
    expect(r.reloaded).toBe(r.html);
    expect(r.html).toBe("<p>a<br>b</p>");
  });

  it("keeps two breaks in a row (a blank line inside a paragraph)", () => {
    const editor = make();
    editor.commands.setContent("<p>a<br><br>b</p>");
    const saved = getTextEditorContent(editor, "markdown");
    setTextEditorContent(editor, saved, "markdown");
    expect(editor.getHTML()).toBe("<p>a<br><br>b</p>");
  });

  it("keeps a break at the end of a line, so the next line stays where it was", () => {
    const editor = make();
    editor.commands.setContent("<p>a<br></p><p>b</p>");
    const saved = getTextEditorContent(editor, "markdown");
    setTextEditorContent(editor, saved, "markdown");
    expect(editor.getHTML()).toBe("<p>a<br></p><p>b</p>");
  });

  it("keeps breaks after bold text and inside list items", () => {
    const editor = make();
    editor.commands.setContent(
      "<p><strong>a</strong><br><br>b</p><ul><li><p>x<br><br>y</p></li></ul>",
    );
    setTextEditorContent(editor, getTextEditorContent(editor, "markdown"), "markdown");
    const html = editor.getHTML();
    expect(html).toContain("<p><strong>a</strong><br><br>b</p>");
    expect(html).toContain("<p>x<br><br>y</p>");
  });

  it("does not pile up breaks over repeated saves", () => {
    const editor = make();
    editor.commands.setContent("<p>a<br><br>b<br></p>");
    for (let i = 0; i < 3; i++) {
      setTextEditorContent(editor, getTextEditorContent(editor, "markdown"), "markdown");
    }
    expect(editor.getHTML()).toBe("<p>a<br><br>b<br></p>");
  });
});
