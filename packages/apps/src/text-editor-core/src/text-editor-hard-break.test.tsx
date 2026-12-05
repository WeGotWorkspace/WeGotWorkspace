/** @vitest-environment jsdom */
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { escapeMarkdownHtml } from "@/lib/markdown-escape-html";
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

  it("writes no raw tag for a thread comment edit, so the comment shows no <br>", () => {
    const editor = new Editor({
      extensions: createTextEditorExtensions({
        format: "markdown",
        links: { linkify: true, openOnClick: false },
        hardBreakHtml: false,
      }),
      content: "",
    });
    editors.push(editor);
    editor.commands.setContent("<p>a<br></p><p>b</p><p>c<br>d</p>");
    const shown = escapeMarkdownHtml(getTextEditorContent(editor, "markdown"));
    expect(shown).not.toContain("<br>");
    expect(shown).not.toMatch(/a\\/);
    expect(shown).toContain("c\\\nd");
  });

  it("keeps a table row on one line when a cell holds a break and html is off", () => {
    const editor = new Editor({
      extensions: createTextEditorExtensions({
        format: "markdown",
        links: { linkify: true, openOnClick: false },
        hardBreakHtml: false,
      }),
      content: "",
    });
    editors.push(editor);
    editor.commands.setContent(
      "<table><tbody><tr><th><p>h1</p></th><th><p>h2</p></th></tr>" +
        "<tr><td><p>a<br>b</p></td><td><p>c</p></td></tr></tbody></table>",
    );
    const saved = getTextEditorContent(editor, "markdown");
    expect(saved).not.toContain("<br>");
    expect(saved).not.toContain("\\");
    setTextEditorContent(editor, saved, "markdown");
    const html = editor.getHTML();
    expect(html).toContain("a b");
    expect(html).toContain("<p>c</p>");
    expect(html.match(/<td/g)).toHaveLength(2);
  });
});
