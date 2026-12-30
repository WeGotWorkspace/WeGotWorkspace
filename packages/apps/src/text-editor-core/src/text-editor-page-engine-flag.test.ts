/** @vitest-environment jsdom */
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import {
  TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY,
  textEditorPageEngineMode,
} from "@/text-editor-core/src/text-editor-page-engine-flag";

const A4 = { format: "a4", orientation: "portrait", layout: "pages" } as const;
const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  window.localStorage.removeItem(TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY);
  document.head.querySelectorAll("style[data-rm-pagination-style]").forEach((s) => s.remove());
  vi.restoreAllMocks();
});

const names = (enabled = true) =>
  createTextEditorExtensions({ format: "markdown", pagination: { setup: A4, enabled } }).map(
    (ext) => ext.name,
  );

describe("page engine flag", () => {
  it("defaults to the library", () => {
    expect(textEditorPageEngineMode()).toBe("library");
    expect(names()).toContain("PaginationPlus");
    expect(names()).not.toContain("textEditorPageEngine");
  });

  it("runs the engine instead of the library when the browser opts in", () => {
    window.localStorage.setItem(TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY, "engine");
    expect(textEditorPageEngineMode()).toBe("engine");
    expect(names()).toContain("textEditorPageEngine");
    expect(names()).not.toContain("PaginationPlus");
  });

  it("ignores an unknown stored value", () => {
    window.localStorage.setItem(TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY, "fast");
    expect(textEditorPageEngineMode()).toBe("library");
  });

  it("no engine plugin for paper None reads layout", () => {
    window.localStorage.setItem(TEXT_EDITOR_PAGE_ENGINE_STORAGE_KEY, "engine");
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      extensions: createTextEditorExtensions({
        format: "markdown",
        pagination: { setup: { ...A4, layout: "continuous", format: "none" }, enabled: false },
      }),
      content: "Hello",
    });
    editors.push(editor);
    const reads = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    editor.commands.insertContent(" world");
    editor.commands.insertContent("!");
    expect(reads).not.toHaveBeenCalled();
    expect(editor.view.dom.classList.contains("rm-with-pagination")).toBe(false);
  });
});
