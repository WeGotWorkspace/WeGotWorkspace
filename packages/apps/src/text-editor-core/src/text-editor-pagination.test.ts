/** @vitest-environment jsdom */
import "@/text-editor-core/src/text-editor-page-engine-register";
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { getTextEditorContent } from "./text-editor-content";
import { createTextEditorExtensions } from "./text-editor-extensions";

const A4 = { format: "a4", orientation: "portrait", layout: "pages" } as const;
const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

describe("Docs pagination", () => {
  it("adds pagination only when a page setup is passed", () => {
    const notes = createTextEditorExtensions({ format: "markdown" }).map((ext) => ext.name);
    expect(notes).not.toContain("textEditorPageEngine");
    const docs = createTextEditorExtensions({
      format: "markdown",
      pagination: { setup: A4, enabled: true },
    }).map((ext) => ext.name);
    expect(docs).toContain("textEditorPageEngine");
  });

  it("takes the page size and 1 inch margins from the page setup", async () => {
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: createTextEditorExtensions({
        format: "markdown",
        pagination: { setup: { ...A4, format: "letter", orientation: "landscape" }, enabled: true },
      }),
      content: "Hello",
    });
    editors.push(editor);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const style = editor.view.dom.style;
    expect(style.getPropertyValue("--rm-page-width")).toBe("1056px");
    expect(style.getPropertyValue("--rm-margin-top")).toBe("96px");
    expect(style.getPropertyValue("--rm-margin-left")).toBe("96px");
  });

  it("marks the editor root only while pages show", async () => {
    const make = (enabled: boolean) => {
      const element = document.createElement("div");
      document.body.append(element);
      const editor = new Editor({
        element,
        extensions: createTextEditorExtensions({
          format: "markdown",
          pagination: { setup: A4, enabled },
        }),
        content: "Hello",
      });
      editors.push(editor);
      return editor;
    };
    const paged = make(true);
    const continuous = make(false);
    // TipTap runs `onCreate` on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(paged.view.dom.classList.contains("rm-with-pagination")).toBe(true);
    expect(continuous.view.dom.classList.contains("rm-with-pagination")).toBe(false);
    // Our stylesheet owns the page box: no inline width.
    expect(paged.view.dom.style.width).toBe("");
  });

  it("does not change the stored Markdown", () => {
    const markdown = "# Title\n\nBody.\n\n<!-- pagebreak -->\n\nMore.";
    const editor = new Editor({
      extensions: createTextEditorExtensions({
        format: "markdown",
        pagination: { setup: A4, enabled: true },
      }),
      content: markdown,
    });
    editors.push(editor);
    expect(getTextEditorContent(editor, "markdown")).toBe(markdown);
  });
});
