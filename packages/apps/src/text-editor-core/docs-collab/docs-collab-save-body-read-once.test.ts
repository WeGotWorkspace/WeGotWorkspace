/** @vitest-environment jsdom */
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createCollaborativeTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { applyContentSeedToYDoc, editorShowsYDoc } from "./docs-collab-editor-surface";
import { collabEditorContentGetter } from "./docs-collab-editor-getter";
import { collabSaveBody } from "./docs-collab-save-body";

/**
 * #3311: a Docs or Notes save reads the bound editor once and decides "edited since this
 * save" from the Y.Doc state. These are the cases the second read used to protect.
 */

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  vi.restoreAllMocks();
});

function liveEditor(doc: Y.Doc, name = "Ada"): Editor {
  const editor = new Editor({
    extensions: createCollaborativeTextEditorExtensions({
      format: "markdown",
      document: doc,
      awareness: new Awareness(doc),
      user: { name, color: "#2563eb" },
      trackChangesUserKey: `${name}:docs/read-once.md`,
    }),
  });
  editors.push(editor);
  return editor;
}

function refsFor(getter: (() => string) | null, override: string | null = null) {
  return { getMarkdownRef: { current: getter }, markdownOverrideRef: { current: override } };
}

/** Two docs that start from the same seed, as two tabs on one document. */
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

describe("collabSaveBody reads the bound editor once (#3311)", () => {
  it("sends the editor's text without reading the doc again while the editor shows it", () => {
    const { mine } = twoTabs("# Plan\n\nFirst line");
    const editor = liveEditor(mine);
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " and more");
    const mount = vi.spyOn(Editor.prototype, "mount");

    const body = collabSaveBody(mine, refsFor(collabEditorContentGetter(editor, "markdown")));

    expect(body?.markdown).toBe("# Plan\n\nFirst line and more");
    expect(mount).not.toHaveBeenCalled();
    expect(editorShowsYDoc(editor, mine)).toBe(true);
  });

  it("sends the doc's longer text when the editor has not caught up with the doc", () => {
    // A rejoin: the server state (with Ben's edit) is in the new doc before the editor
    // bound to the old one hands over.
    const { mine: old, theirs } = twoTabs("First line");
    const editor = liveEditor(old);
    liveEditor(theirs, "Ben").commands.insertContentAt(11, " from Ben");
    const rejoined = new Y.Doc();
    sync(theirs, rejoined);

    const body = collabSaveBody(rejoined, refsFor(collabEditorContentGetter(editor, "markdown")));

    expect(editorShowsYDoc(editor, rejoined)).toBe(false);
    expect(body?.markdown).toBe("First line from Ben");
  });

  it("sends the doc's longer text for a getter that is not a bound editor's", () => {
    const { mine, theirs } = twoTabs("First line");
    liveEditor(theirs, "Ben").commands.insertContentAt(11, " from Ben");
    sync(theirs, mine);

    // Source view hands the save its text field's value.
    const body = collabSaveBody(
      mine,
      refsFor(() => "First line"),
    );

    expect(body?.markdown).toBe("First line from Ben");
  });

  it("saves the text a departed peer left in the doc (#3215)", () => {
    const { mine, theirs } = twoTabs("Shared notes");
    const editor = liveEditor(mine);
    // Ben typed and left inside the save delay: his text reached this tab only.
    liveEditor(theirs, "Ben").commands.insertContentAt(13, ", Ben's part");
    sync(theirs, mine);

    const body = collabSaveBody(mine, refsFor(collabEditorContentGetter(editor, "markdown")));
    if (!body) throw new Error("expected a body");
    body.startSave();

    expect(body.markdown).toBe("Shared notes, Ben's part");
    expect(body.editedSince(body.markdown, collabEditorContentGetter(editor, "markdown"))).toBe(
      false,
    );
  });
});

describe("collabSaveBody decides 'edited since this save' from the doc state (#3311)", () => {
  it("is not edited when nothing changed during the request", () => {
    const { mine } = twoTabs("Draft");
    const editor = liveEditor(mine);
    const getter = collabEditorContentGetter(editor, "markdown");
    const body = collabSaveBody(mine, refsFor(getter));
    if (!body) throw new Error("expected a body");
    body.startSave();

    expect(body.editedSince(body.markdown, getter)).toBe(false);
  });

  it("is edited after typing during the request", () => {
    const { mine } = twoTabs("Draft");
    const editor = liveEditor(mine);
    const getter = collabEditorContentGetter(editor, "markdown");
    const body = collabSaveBody(mine, refsFor(getter));
    if (!body) throw new Error("expected a body");
    body.startSave();
    editor.commands.insertContentAt(6, "!");

    expect(body.editedSince(body.markdown, getter)).toBe(true);
  });

  it("is edited when a remote update arrives during the request", () => {
    const { mine, theirs } = twoTabs("Draft");
    const editor = liveEditor(mine);
    const getter = collabEditorContentGetter(editor, "markdown");
    const body = collabSaveBody(mine, refsFor(getter));
    if (!body) throw new Error("expected a body");
    body.startSave();
    liveEditor(theirs, "Ben").commands.insertContentAt(6, " by Ben");
    sync(theirs, mine);

    expect(body.editedSince(body.markdown, getter)).toBe(true);
  });

  it("is not edited after a 412 reload and merge whose text the request then sent", () => {
    const { mine, theirs } = twoTabs("Draft");
    const editor = liveEditor(mine);
    const getter = collabEditorContentGetter(editor, "markdown");
    const body = collabSaveBody(mine, refsFor(getter));
    if (!body) throw new Error("expected a body");
    body.startSave();
    // The server had Ben's save: the 412 reload merges it, the retry sends the merged text.
    liveEditor(theirs, "Ben").commands.insertContentAt(6, " by Ben");
    sync(theirs, mine);
    const merged = body.afterMerge();

    expect(merged).toBe("Draft by Ben");
    expect(body.editedSince(merged, getter)).toBe(false);
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!");
    expect(body.editedSince(merged, getter)).toBe(true);
  });

  it("is not edited for a save sent before the editor bound (a title edit first)", () => {
    const { mine, theirs } = twoTabs("Body");
    const body = collabSaveBody(mine, refsFor(null, "Body"));
    if (!body) throw new Error("expected a body");
    body.startSave();
    // A peer's update during the request: with no editor there is no typing to keep.
    liveEditor(theirs, "Ben").commands.insertContentAt(5, " by Ben");
    sync(theirs, mine);

    expect(body.editedSince("Body", null)).toBe(false);
  });

  it("checks the editor bound during the request against the doc state", () => {
    const { mine } = twoTabs("Body");
    const body = collabSaveBody(mine, refsFor(null, "Body"));
    if (!body) throw new Error("expected a body");
    body.startSave();
    const editor = liveEditor(mine);
    const getter = collabEditorContentGetter(editor, "markdown");

    expect(body.editedSince("Body", getter)).toBe(false);
    editor.commands.insertContentAt(5, "!");
    expect(body.editedSince("Body", getter)).toBe(true);
  });
});
