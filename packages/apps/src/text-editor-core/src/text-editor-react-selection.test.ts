// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "./text-editor-extensions";
import { shieldFromReactSelection } from "./text-editor-react-selection";

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

describe("text editor React selection", () => {
  it("gives the editor's root a selectionStart, so React reads it instead of walking the editor", () => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: createTextEditorExtensions({ format: "markdown" }),
      content: "Hello world",
    });
    editors.push(editor);
    const dom = editor.view.dom as HTMLElement & { selectionStart: number; value: string };
    expect("selectionStart" in dom).toBe(true);
    expect(dom.selectionStart).toBe(0);
    expect(dom.value.length).toBe(0);
  });

  it("ignores what React writes back, and leaves the element as it was once removed", () => {
    const dom = document.createElement("div") as HTMLDivElement & { selectionStart?: number };
    const remove = shieldFromReactSelection(dom);
    dom.selectionStart = 7;
    expect(dom.selectionStart).toBe(0);
    remove();
    expect("selectionStart" in dom).toBe(false);
  });
});
