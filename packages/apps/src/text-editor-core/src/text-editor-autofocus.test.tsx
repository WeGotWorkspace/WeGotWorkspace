/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { beforeAll, describe, expect, it } from "vitest";
import { TextEditor } from "@/text-editor-core/src/text-editor";
import { TooltipProvider } from "@/ui/tooltip";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const nextFrames = () =>
  new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

function Form({ autofocus, onReady }: { autofocus?: false; onReady: (e: Editor | null) => void }) {
  return (
    <TooltipProvider delayDuration={0}>
      <input aria-label="To" autoFocus />
      <TextEditor
        format="html"
        content="<p></p>"
        ariaLabel="Message"
        formatBar={false}
        onEditorReady={onReady}
        autofocus={autofocus}
      />
    </TooltipProvider>
  );
}

describe("TextEditor autofocus", () => {
  it("with autofocus false, leaves the caret in the field the person is typing in (#3102)", async () => {
    let editor: Editor | null = null;
    render(<Form autofocus={false} onReady={(next) => (editor = next ?? editor)} />);
    await waitFor(() => expect(editor).not.toBeNull());
    await nextFrames();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "To" }));
  });
});
