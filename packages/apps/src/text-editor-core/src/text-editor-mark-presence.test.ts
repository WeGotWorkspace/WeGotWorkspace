/** @vitest-environment jsdom */
import { Editor } from "@tiptap/react";
import "@/text-editor-core/src/text-editor-track-changes-augmentation";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { applyContentSeedToYDoc } from "../docs-collab/docs-collab-editor-surface";
import { createCollaborativeTextEditorExtensions } from "./text-editor-extensions";
import { commentPresence, trackPresence } from "./text-editor-mark-presence";
import { getDocsTrackChangeGroups } from "./text-editor-track-changes";

beforeEach(() => {
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
});

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function collabEditor(ydoc: Y.Doc, seed: string | null) {
  if (seed != null) applyContentSeedToYDoc(ydoc, seed, "markdown");
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createCollaborativeTextEditorExtensions({
      document: ydoc,
      awareness: new Awareness(ydoc),
      trackChangesUserKey: crypto.randomUUID(),
      user: { name: "Alex", color: "#2563eb" },
      format: "markdown",
    }),
  });
  editors.push(editor);
  return editor;
}

function suggestInsert(editor: Editor, at: number, text: string) {
  editor.commands.setSuggestMode();
  editor.commands.setTextSelection({ from: at, to: at });
  const view = editor.view;
  const handled = view.someProp("handleTextInput", (handler) =>
    (handler as (v: typeof view, f: number, t: number, s: string) => boolean)(view, at, at, text),
  );
  if (!handled) view.dispatch(editor.state.tr.insertText(text, at, at));
}

const tracked = (editor: Editor) => trackPresence.key.getState(editor.state);
const commented = (editor: Editor) => commentPresence.key.getState(editor.state);

describe("mark presence", () => {
  it("knows a plain document holds no suggestion and no comment", () => {
    const editor = collabEditor(new Y.Doc(), "Hello world");
    expect(tracked(editor)).toBe(false);
    expect(commented(editor)).toBe(false);
    editor.commands.insertContentAt(6, "big ");
    expect(tracked(editor)).toBe(false);
    expect(getDocsTrackChangeGroups(editor)).toEqual([]);
  });

  it("turns on with a suggestion and off once it is accepted", () => {
    const editor = collabEditor(new Y.Doc(), "Hello world");
    suggestInsert(editor, 12, "!");
    expect(tracked(editor)).toBe(true);
    expect(getDocsTrackChangeGroups(editor)).toHaveLength(1);
    editor.commands.acceptAll();
    expect(tracked(editor)).toBe(false);
    expect(getDocsTrackChangeGroups(editor)).toEqual([]);
  });

  it("turns on with a comment mark and off once it is removed", () => {
    const editor = collabEditor(new Y.Doc(), "Hello world");
    const mark = editor.schema.marks.comment!.create({ id: "c1" });
    editor.view.dispatch(editor.state.tr.addMark(1, 6, mark));
    expect(commented(editor)).toBe(true);
    editor.view.dispatch(editor.state.tr.removeMark(1, 6, editor.schema.marks.comment));
    expect(commented(editor)).toBe(false);
  });

  it("sees a suggestion another person makes", () => {
    const first = new Y.Doc();
    const second = new Y.Doc();
    first.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "peer") Y.applyUpdate(second, update, "peer");
    });
    second.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "peer") Y.applyUpdate(first, update, "peer");
    });
    const mine = collabEditor(first, "Hello world");
    const theirs = collabEditor(second, null);
    expect(tracked(mine)).toBe(false);

    suggestInsert(theirs, 12, "!");
    expect(tracked(theirs)).toBe(true);
    expect(tracked(mine)).toBe(true);
    expect(getDocsTrackChangeGroups(mine)).toHaveLength(1);
  });

  it("finds suggestions already in a document it opens", () => {
    const ydoc = new Y.Doc();
    const writer = collabEditor(ydoc, "Hello world");
    suggestInsert(writer, 12, "!");
    const reader = collabEditor(ydoc, null);
    expect(tracked(reader)).toBe(true);
  });
});
