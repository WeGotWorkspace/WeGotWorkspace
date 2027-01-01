// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { activeHeadingIndex } from "./use-docs-outline-active";

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
});

const CONTENT = [
  "<h1>One</h1>",
  "<p>text</p>",
  "<h2>Two</h2>",
  "<blockquote><h3>Three in a quote</h3></blockquote>",
  "<ul><li><p>item</p></li><li><h4>Four in a list</h4></li></ul>",
  "<p>text</p>",
  "<h2>Five</h2>",
  "<p>text</p>",
  "<h6>Six</h6>",
].join("");

/** An editor in a 1000 px scrollport; heading N (document order) sits at N × 100 − scroll. */
function setup(scroll: number) {
  const port = document.createElement("div");
  port.className = "text-editor-sheet--fill";
  document.body.append(port);
  Object.defineProperties(port, {
    clientHeight: { value: 1000 },
    scrollHeight: { value: 100_000 },
    scrollTop: { value: scroll },
  });
  const element = document.createElement("div");
  port.append(element);
  const editor = new Editor({
    element,
    extensions: createTextEditorExtensions({ format: "markdown" }),
    content: CONTENT,
  });
  editors.push(editor);
  const headings = () => Array.from(editor.view.dom.querySelectorAll("h1, h2, h3, h4, h5, h6"));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const index = headings().indexOf(this);
    const top = this === port ? 0 : index >= 0 ? index * 100 - scroll : 0;
    return {
      top,
      bottom: top + 20,
      left: 0,
      right: 0,
      width: 0,
      height: 20,
      x: 0,
      y: top,
    } as DOMRect;
  });
  return { editor, headings };
}

describe("activeHeadingIndex", () => {
  it("finds every heading, nested ones too, and the last one above the reading line", () => {
    // Reading line: 0 + 1000 × 0.28 = 280.
    for (const scroll of [0, 50, 100, 250, 399, 450]) {
      const { editor, headings } = setup(scroll);
      expect(headings()).toHaveLength(6);
      let expected = 0;
      headings().forEach((_heading, i) => {
        if (i * 100 - scroll <= 280) expected = i;
      });
      expect(activeHeadingIndex(editor), `scroll ${scroll}`).toBe(expected);
    }
  });

  it("answers null without headings", () => {
    const element = document.createElement("div");
    const editor = new Editor({
      element,
      extensions: createTextEditorExtensions({ format: "markdown" }),
      content: "<p>just text</p>",
    });
    editors.push(editor);
    expect(activeHeadingIndex(editor)).toBeNull();
  });
});
