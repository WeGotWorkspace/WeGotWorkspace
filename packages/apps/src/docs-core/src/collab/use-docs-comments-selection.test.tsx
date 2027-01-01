// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { useDocsCommentsSelection } from "./use-docs-comments-selection";
import { useDocsCommentsSelectionVersion } from "./use-docs-comments-selection-version";

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function setup() {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createTextEditorExtensions({ format: "markdown" }),
    content: "Hello world, some text to select.",
  });
  editors.push(editor);
  const bumps = vi.fn();
  const { result } = renderHook(() => {
    const { selectionVersion, bumpSelectionVersion } = useDocsCommentsSelectionVersion();
    return useDocsCommentsSelection({
      editor,
      commentsVisible: true,
      selectionVersion,
      bumpSelectionVersion: () => {
        bumps();
        bumpSelectionVersion();
      },
      openThreadIds: new Set(),
      draftThreadRef: { current: null },
      activeThreadIdRef: { current: null },
      dismissedSelectionRef: { current: null },
      activateThreadFromMark: () => undefined,
    });
  });
  return { editor, bumps, result };
}

describe("useDocsCommentsSelection", () => {
  it("does not bump for a caret that only moves, and does for a range and its end", () => {
    const { editor, bumps, result } = setup();
    act(() => {
      editor.commands.setTextSelection(2);
      editor.commands.setTextSelection(5);
      editor.commands.insertContent("abc");
    });
    expect(bumps).not.toHaveBeenCalled();
    expect(result.current.selectionQualifiesForComment).toBe(false);

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    expect(bumps).toHaveBeenCalledTimes(1);
    expect(result.current.selectionQualifiesForComment).toBe(true);

    act(() => {
      editor.commands.setTextSelection(3);
    });
    expect(bumps).toHaveBeenCalledTimes(2);
    expect(result.current.selectionQualifiesForComment).toBe(false);

    act(() => {
      editor.commands.setTextSelection(4);
    });
    expect(bumps).toHaveBeenCalledTimes(2);
  });
});
