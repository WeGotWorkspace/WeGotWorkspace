/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { NotesExportMenu } from "@/notes-core/src/notes-export-menu";

const editor = { id: "editor" };
const print = vi.fn();
const downloadMarkdown = vi.fn();
let boundEditor: unknown = editor;

vi.mock("@/text-editor-core/src/text-editor-print", () => ({
  printTextEditorSheet: (...a: unknown[]) => print(...a),
  prepareTextEditorPrint: () => {},
  cancelPreparedTextEditorPrint: () => {},
}));
vi.mock("@/notes-core/src/notes-markdown-export", () => ({
  downloadNoteAsMarkdown: (...args: unknown[]) => downloadMarkdown(...args),
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

afterEach(() => {
  cleanup();
  boundEditor = editor;
  vi.clearAllMocks();
});

function renderMenu() {
  render(
    <TooltipProvider>
      <NotesExportMenu editor={boundEditor as never} title="Quote" tags={[]} label="Export" />
    </TooltipProvider>,
  );
}

function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });
}

describe("NotesExportMenu", () => {
  it("offers Markdown and Print, without Invite or Word", () => {
    renderMenu();
    openMenu();
    expect(screen.getByRole("menuitem", { name: /Download Markdown/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Print" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Invite/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Word/ })).toBeNull();
  });

  it("prints the note's editor and downloads its Markdown", () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Print" }));
    expect(print).toHaveBeenCalledWith(editor, { title: "Quote", pageMargin: "0.75in" });
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Download Markdown/ }));
    expect(downloadMarkdown).toHaveBeenCalledWith(editor, "Quote", []);
  });

  it("is disabled until the editor is bound", () => {
    boundEditor = null;
    render(
      <TooltipProvider>
        <NotesExportMenu editor={boundEditor as never} title="Quote" tags={[]} label="Export" />
      </TooltipProvider>,
    );
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
