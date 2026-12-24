/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommentMark,
  syncPersistedCommentMarks,
} from "@/text-editor-core/src/text-editor-comment-commands";
import type { DocsFileThread, DocsThreadsClient } from "./docs-threads-types";
import { useDocsComments } from "./use-docs-comments";

const PATH = "/users/bob/docs/plan.md";
const AUTHOR = { id: "u-1", name: "Alex" };
const HTML =
  '<p>Sed <span data-comment-id="c-1">consectetur</span> est at lobortis. Praesent <span data-comment-id="c-1">consectetur</span> et.</p>';
afterEach(() => cleanup());

describe("a comment on two places", () => {
  // Anchor text that is not the marked words, so the sync leaves both places alone.
  it("activates without looping and marks both places active", async () => {
    const editor = new Editor({
      extensions: [StarterKit.configure({ undoRedo: false }), CommentMark],
      content: HTML,
    });
    const thread = {
      id: "c-1",
      anchorText: "consectetur est at",
      createdAt: "2026-01-01T00:00:00.000Z",
      createdBy: AUTHOR,
      resolved: false,
      kind: "comment",
      path: PATH,
      changeId: null,
      anchorFrom: null,
      anchorTo: null,
      anchorOccurrence: null,
      archived: false,
      reactions: [],
      messages: [{ id: "m", body: "x", createdAt: "2026-01-01T00:00:00.000Z", author: AUTHOR }],
    } as unknown as DocsFileThread;
    const unused = () => Promise.reject(new Error("no"));
    const client = {
      list: () => Promise.resolve([thread]),
      create: unused,
      reply: unused,
      react: unused,
      patch: unused,
      changes: unused,
    } as unknown as DocsThreadsClient;
    const { result } = renderHook(() =>
      useDocsComments({
        ydoc: null,
        editor,
        currentUser: AUTHOR,
        docPath: PATH,
        threadsClient: client,
      }),
    );
    await waitFor(() => expect(result.current.openThreads).toHaveLength(1));
    await act(async () => {
      result.current.activateThreadFromMark("c-1", 5);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    // The active class comes from a decoration on every place the comment sits.
    const active = editor.view.dom.querySelectorAll(".comment-mark--active");
    expect(active).toHaveLength(2);
    editor.destroy();
  });
});

describe("the same comment marked on the same words twice", () => {
  it("is cleaned up to one place when the thread list syncs", () => {
    const editor = new Editor({
      extensions: [StarterKit.configure({ undoRedo: false }), CommentMark],
      content: HTML,
    });
    syncPersistedCommentMarks(editor, [
      {
        id: "c-1",
        anchorText: "consectetur",
        anchorOccurrence: 1,
        resolved: false,
        messages: [{}],
      },
    ]);
    const spans = editor.view.dom.querySelectorAll('[data-comment-id="c-1"]');
    expect(spans).toHaveLength(1);
    // The place the anchor points at (the second occurrence) is the one kept.
    expect(spans[0]!.previousSibling?.textContent).toContain("Praesent");
    editor.destroy();
  });
});

describe("a selection that reaches over a comment", () => {
  it("is kept when the thread opens (double-click on a paragraph that holds a comment)", async () => {
    const editor = new Editor({
      extensions: [StarterKit.configure({ undoRedo: false }), CommentMark],
      content: '<p>Sed <span data-comment-id="c-1">consectetur</span> est at lobortis.</p>',
    });
    const { selectionExceedsComment, activateCommentThreadInEditor } =
      await import("./docs-comments/docs-comments-editor-actions");
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
    expect(selectionExceedsComment(editor, "c-1")).toBe(true);

    activateCommentThreadInEditor(editor, "c-1", null);
    expect(editor.state.selection.empty).toBe(false);
    expect(editor.state.selection.from).toBe(1);
    editor.destroy();
  });
});
