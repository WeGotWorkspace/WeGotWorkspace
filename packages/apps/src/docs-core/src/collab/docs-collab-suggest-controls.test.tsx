/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { DocsCollabSuggestControls } from "@/docs-core/src/collab/docs-collab-suggest-controls";
import { createCollaborativeTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { getTrackChangesMode } from "@/text-editor-core/src/text-editor-track-changes";
import { docsLabels } from "@/docs-core/src/docs-labels";

const showToast = vi.fn();

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: showToast,
    dismiss: vi.fn(),
    showSuccess: vi.fn(),
    showError: vi.fn(),
  }),
}));

function createCollabEditor() {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const element = document.createElement("div");
  document.body.appendChild(element);
  return new Editor({
    element,
    extensions: createCollaborativeTextEditorExtensions({
      document: ydoc,
      awareness,
      trackChangesUserKey: crypto.randomUUID(),
      user: { name: "Alex", color: "#3366ff" },
      format: "markdown",
    }),
  });
}

/** The trigger opens on the keyboard (Radix dropdowns open on pointer-down in a browser). */
function openMenu(trigger: HTMLElement) {
  fireEvent.keyDown(trigger, { key: "Enter" });
}

describe("DocsCollabSuggestControls", () => {
  let editor: Editor;

  beforeEach(() => {
    showToast.mockClear();
  });

  afterEach(() => {
    editor?.destroy();
  });

  it("shows what you are doing now: Editing with a pencil", () => {
    editor = createCollabEditor();
    render(<DocsCollabSuggestControls editor={editor} />);

    const trigger = screen.getByRole("button", { name: /Editing mode/ });
    expect(trigger.className).toContain("docs-collab-suggest-controls");
    expect(trigger.textContent).toContain(docsLabels.editingModeChoice);
    expect(trigger.querySelector("svg.lucide-pencil")).not.toBeNull();
    expect(trigger.querySelector("svg.lucide-chevron-down")).not.toBeNull();
  });

  it("switches to Suggesting and back from the menu, and toasts both ways", async () => {
    editor = createCollabEditor();
    render(<DocsCollabSuggestControls editor={editor} />);

    openMenu(screen.getByRole("button", { name: /Editing mode/ }));
    fireEvent.click(await screen.findByText(docsLabels.suggestingModeChoice));
    expect(getTrackChangesMode(editor)).toBe("suggest");
    expect(showToast).toHaveBeenCalledWith(docsLabels.toastSwitchedToSuggestMode);

    const trigger = screen.getByRole("button", { name: /Editing mode/ });
    expect(trigger.textContent).toContain(docsLabels.suggestingModeChoice);
    expect(trigger.querySelector("svg.lucide-sparkles")).not.toBeNull();

    openMenu(trigger);
    fireEvent.click(await screen.findByText(docsLabels.editingModeChoice));
    expect(getTrackChangesMode(editor)).toBe("edit");
    expect(showToast).toHaveBeenCalledWith(docsLabels.toastSwitchedToEditMode);
  });

  it("keeps the control visible but non-interactive when disabled", () => {
    editor = createCollabEditor();
    editor.commands.setSuggestMode();
    render(<DocsCollabSuggestControls editor={editor} disabled />);

    const trigger = screen.getByRole("button", { name: /Editing mode/ });
    expect(trigger).toHaveProperty("disabled", true);
    expect(trigger.textContent).toContain(docsLabels.suggestingModeChoice);
    openMenu(trigger);
    expect(screen.queryByText(docsLabels.editingModeChoiceDescription)).toBeNull();
    expect(getTrackChangesMode(editor)).toBe("suggest");
    expect(showToast).not.toHaveBeenCalled();
  });
});
