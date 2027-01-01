/** @vitest-environment jsdom */
import { act, render, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { DocsCollabEditor } from "@/text-editor-core/docs-collab/docs-collab-editor";
import { applyContentSeedToYDoc } from "@/text-editor-core/docs-collab/docs-collab-editor-surface";

// #3308: every selection change set the awareness user again, through a command: one more
// transaction, so the whole editor ran again on every key.
describe("DocsCollabEditor awareness user", () => {
  it("sets the user once, and again only when the awareness lost it", async () => {
    const ydoc = new Y.Doc();
    applyContentSeedToYDoc(ydoc, "Some text to type in");
    const awareness = new Awareness(ydoc);
    const user = { name: "Alex", color: "#336699" };
    let editor: Editor | null = null;
    const view = render(
      <DocsCollabEditor
        ydoc={ydoc}
        awareness={awareness}
        user={user}
        trackChangesUserKey="alex:"
        editable
        autofocus={false}
        formatBar={false}
        onEditorReady={(next) => {
          editor = next;
        }}
      />,
    );
    await waitFor(() => expect(editor?.getText()).toContain("Some text"));
    expect(awareness.getLocalState()?.user).toEqual(user);

    const dispatch = vi.spyOn(editor!.view, "dispatch");
    act(() => {
      editor!.commands.setTextSelection(3);
      editor!.commands.insertContent("abc");
      editor!.commands.setTextSelection(8);
    });
    // Three transactions of its own, none added for the user.
    expect(dispatch).toHaveBeenCalledTimes(3);

    awareness.setLocalStateField("user", null);
    act(() => {
      editor!.commands.setTextSelection(2);
    });
    expect(awareness.getLocalState()?.user).toEqual(user);
    view.unmount();
  });
});
