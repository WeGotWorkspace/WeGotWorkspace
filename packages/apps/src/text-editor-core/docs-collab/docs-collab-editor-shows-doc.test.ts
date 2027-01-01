/** @vitest-environment jsdom */
import { Editor } from "@tiptap/core";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createCollaborativeTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { applyContentSeedToYDoc, editorShowsYDoc } from "./docs-collab-editor-surface";

/** Counts the full comparisons: a copy of the doc converted with the editor's schema. */
const conversions = vi.hoisted(() => ({ count: 0 }));
vi.mock("@tiptap/y-tiptap", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tiptap/y-tiptap")>();
  return {
    ...original,
    yXmlFragmentToProseMirrorRootNode: (
      ...args: Parameters<typeof original.yXmlFragmentToProseMirrorRootNode>
    ) => {
      conversions.count += 1;
      return original.yXmlFragmentToProseMirrorRootNode(...args);
    },
  };
});

/**
 * #3266: a save checks that the editor shows the Y.Doc (#3311) without copying and converting
 * a long document every time: once it did, it still does while every change to the body went
 * through the editor's binding.
 */

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  conversions.count = 0;
});

function liveEditor(doc: Y.Doc, name = "Ada"): Editor {
  const editor = new Editor({
    extensions: createCollaborativeTextEditorExtensions({
      format: "markdown",
      document: doc,
      awareness: new Awareness(doc),
      user: { name, color: "#2563eb" },
      trackChangesUserKey: `${name}:docs/shows-doc.md`,
    }),
  });
  editors.push(editor);
  return editor;
}

function twoTabs(markdown: string): { mine: Y.Doc; theirs: Y.Doc } {
  const mine = new Y.Doc();
  applyContentSeedToYDoc(mine, markdown);
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
  return { mine, theirs };
}

function sync(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
}

describe("editorShowsYDoc compares in full once (#3266)", () => {
  it("answers from the binding after the first comparison, through my own edits", () => {
    const { mine } = twoTabs("# Plan\n\nFirst line");
    const editor = liveEditor(mine);
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    expect(conversions.count).toBe(1);

    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " and more");
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!");
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    expect(conversions.count).toBe(1);
  });

  it("still answers from the binding after a peer's edit it drew", () => {
    const { mine, theirs } = twoTabs("First line");
    const editor = liveEditor(mine);
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    liveEditor(theirs, "Ben").commands.insertContentAt(11, " from Ben");
    sync(theirs, mine);

    expect(editor.getText()).toContain("First line from Ben");
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    expect(conversions.count).toBe(1);
  });

  it("compares in full again after a body change its binding did not draw", () => {
    const { mine, theirs } = twoTabs("First line");
    const editor = liveEditor(mine);
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    // The binding is torn down (a rejoin hands the editor over): changes reach the doc only.
    const binding = (ySyncPluginKey.getState(editor.state) as { binding: { destroy(): void } })
      .binding;
    binding.destroy();
    liveEditor(theirs, "Ben").commands.insertContentAt(11, " from Ben");
    sync(theirs, mine);

    expect(editorShowsYDoc(editor, mine)).toBe(false);
    expect(conversions.count).toBe(2);
  });

  it("is false for a destroyed editor", () => {
    const { mine } = twoTabs("First line");
    const editor = liveEditor(mine);
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    editor.destroy();
    expect(editorShowsYDoc(editor, mine)).toBe(false);
  });

  it("does not count changes outside the body", () => {
    const { mine } = twoTabs("First line");
    const editor = liveEditor(mine);
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    mine.getMap("comments").set("c1", "a comment");
    expect(editorShowsYDoc(editor, mine)).toBe(true);
    expect(conversions.count).toBe(1);
  });
});
