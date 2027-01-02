// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";

describe("keepNodeViews", () => {
  it("does not draw the document again when the node views are set a second time", () => {
    const editor = new Editor({
      extensions: createTextEditorExtensions({ format: "markdown" }),
      content: '<p>one</p><ul data-type="taskList"><li data-type="taskItem">task</li></ul>',
    });
    const first = editor.view.dom.firstElementChild;
    editor.createNodeViews();
    expect(editor.view.dom.firstElementChild).toBe(first);
    editor.destroy();
  });

  it("sets them again once they were cleared", () => {
    const editor = new Editor({
      extensions: createTextEditorExtensions({ format: "markdown" }),
      content: "<p>one</p>",
    });
    const views = Object.keys(editor.view.props.nodeViews ?? {});
    editor.view.setProps({ nodeViews: {} });
    editor.createNodeViews();
    expect(Object.keys(editor.view.props.nodeViews ?? {})).toEqual(views);
    editor.destroy();
  });
});
