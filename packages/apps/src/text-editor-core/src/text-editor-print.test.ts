/** @vitest-environment jsdom */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { Editor } from "@tiptap/react";
import {
  cancelPreparedTextEditorPrint,
  prepareTextEditorPrint,
  printTextEditorSheet,
  PRINT_IMAGE_WAIT_MS,
  waitForSheetImages,
} from "./text-editor-print";

function createMockEditor(editorRoot: HTMLElement, proseMirror?: HTMLElement): Editor {
  const dom = proseMirror ?? editorRoot.querySelector(".ProseMirror") ?? editorRoot;
  return {
    view: {
      dom,
    },
    state: { doc: {} },
  } as unknown as Editor;
}

function buildEditorDom(options?: { viewSource?: boolean; hideFormatted?: boolean }) {
  const source = document.createElement("div");
  source.className = "text-editor__source source-view";
  source.textContent = "# Markdown source";

  const formatted = document.createElement("div");
  formatted.className = "text-editor__formatted";
  if (options?.hideFormatted) {
    formatted.style.display = "none";
  }

  const sheet = document.createElement("div");
  sheet.className = "text-editor-sheet text-editor-sheet--fill";
  const surface = document.createElement("div");
  surface.className = "text-editor-sheet__surface";
  const prose = document.createElement("div");
  prose.className = "ProseMirror text-editor-prose";
  prose.textContent = "Formatted document body";
  surface.appendChild(prose);
  sheet.appendChild(surface);
  formatted.appendChild(sheet);

  const body = document.createElement("div");
  body.className = "text-editor__body";
  body.appendChild(source);
  body.appendChild(formatted);

  const editorRoot = document.createElement("div");
  editorRoot.className = cn("text-editor", options?.viewSource && "text-editor--view-source");
  editorRoot.appendChild(body);
  document.body.appendChild(editorRoot);

  return { editorRoot, surface, source, formatted, prose };
}

function cn(...parts: Array<string | false | undefined>) {
  return parts.filter(Boolean).join(" ");
}

describe("printTextEditorSheet", () => {
  let printSpy: ReturnType<typeof vi.fn>;

  // Printing waits for images and two frames, so it finishes later. Fake timers and
  // instant frames keep each test's print inside that test.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    printSpy = vi.fn();
    const original = Object.getOwnPropertyDescriptor(
      window.HTMLIFrameElement.prototype,
      "contentWindow",
    )!;
    vi.spyOn(window.HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(
      function (this: HTMLIFrameElement) {
        const w = original.get!.call(this) as Window | null;
        if (w) (w as unknown as { print: unknown }).print = printSpy;
        return w;
      },
    );
    vi.spyOn(window, "print").mockImplementation(() => {});
  });

  afterEach(async () => {
    await vi.runAllTimersAsync();
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const printFrame = () => document.querySelector("iframe") as HTMLIFrameElement | null;

  it("prints a copy of the sheet from a hidden frame and leaves the page alone", async () => {
    document.documentElement.dataset.theme = "dark";
    const { editorRoot, prose } = buildEditorDom();
    try {
      printTextEditorSheet(createMockEditor(editorRoot, prose));
      await vi.advanceTimersByTimeAsync(300);

      const frame = printFrame()!;
      expect(frame).toBeTruthy();
      expect(frame.style.height).toBe("900px");
      expect(printSpy).toHaveBeenCalledTimes(1);
      const doc = frame.contentDocument!;
      expect(doc.querySelector(".text-editor-sheet__surface--print")?.textContent).toContain(
        "Formatted document body",
      );
      expect(doc.documentElement.classList.contains("text-editor-print-active")).toBe(true);
      // Paper is white: the frame is light, the page is not touched.
      expect(doc.documentElement.dataset.theme).toBe("light");
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(document.documentElement.classList.contains("text-editor-print-active")).toBe(false);
      expect(document.body.classList.contains("text-editor-print-active")).toBe(false);
      expect(doc.documentElement.style.getPropertyValue("--text-editor-print-page-margin")).toBe(
        "0.75in",
      );
      expect(
        doc.documentElement.style.getPropertyValue("--text-editor-print-prose-font-size"),
      ).toBe("16px");

      // iOS renders the preview after print() returns and can fire afterprint at once:
      // the frame must outlive it, and goes at the next print or after a long wait.
      frame.contentWindow!.dispatchEvent(new Event("afterprint"));
      expect(printFrame()).toBe(frame);
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
      expect(printFrame()).toBeNull();
    } finally {
      delete document.documentElement.dataset.theme;
      editorRoot.remove();
    }
  });

  it("copies only the formatted sheet in view-source split layout", async () => {
    const { editorRoot, prose } = buildEditorDom({ viewSource: true });
    printTextEditorSheet(createMockEditor(editorRoot, prose));
    await vi.advanceTimersByTimeAsync(10);

    const text = printFrame()!.contentDocument!.body.textContent;
    expect(text).toContain("Formatted document body");
    expect(text).not.toContain("# Markdown source");
    editorRoot.remove();
  });

  it("finds the formatted sheet when the formatted pane is display:none (portrait source view)", async () => {
    const { editorRoot, prose } = buildEditorDom({ viewSource: true, hideFormatted: true });
    printTextEditorSheet(createMockEditor(editorRoot, prose));
    await vi.advanceTimersByTimeAsync(10);

    const doc = printFrame()!.contentDocument!;
    expect(doc.body.textContent).toContain("Formatted document body");
    // The hidden pane's inline `display:none` is not copied: the copy is visible.
    expect((doc.querySelector(".text-editor__formatted") as HTMLElement).style.display).toBe("");
    editorRoot.remove();
  });

  it("puts a host title first and uses the host's page margin", async () => {
    const { editorRoot, prose } = buildEditorDom();
    printTextEditorSheet(createMockEditor(editorRoot, prose), {
      title: "  My note ",
      pageMargin: "20mm",
    });
    await vi.advanceTimersByTimeAsync(10);

    const doc = printFrame()!.contentDocument!;
    const surface = doc.querySelector(".text-editor-sheet__surface--print")!;
    expect(surface.firstElementChild?.tagName).toBe("H1");
    expect(surface.firstElementChild?.textContent).toBe("My note");
    expect(doc.documentElement.style.getPropertyValue("--text-editor-print-page-margin")).toBe(
      "20mm",
    );
    // The live sheet has no title added.
    expect(document.querySelector(".text-editor-print-title")).toBeNull();
    editorRoot.remove();
  });

  it("waits for a Drive image that is still loading before printing", async () => {
    const { editorRoot, prose } = buildEditorDom();
    const img = document.createElement("img");
    img.dataset.loading = "true";
    prose.appendChild(img);

    printTextEditorSheet(createMockEditor(editorRoot, prose));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(printSpy).not.toHaveBeenCalled();

    delete img.dataset.loading;
    await vi.advanceTimersByTimeAsync(200);
    expect(printSpy).toHaveBeenCalledTimes(1);
    editorRoot.remove();
  });

  it("does not print when the editor unmounts while an image loads", async () => {
    const { editorRoot, prose } = buildEditorDom();
    const img = document.createElement("img");
    img.dataset.loading = "true";
    prose.appendChild(img);

    printTextEditorSheet(createMockEditor(editorRoot, prose));
    editorRoot.remove();
    await vi.advanceTimersByTimeAsync(200);

    expect(printSpy).not.toHaveBeenCalled();
    expect(printFrame()).toBeNull();
  });

  it("replaces an earlier print frame instead of stacking them", async () => {
    const { editorRoot, prose } = buildEditorDom();
    printTextEditorSheet(createMockEditor(editorRoot, prose));
    await vi.advanceTimersByTimeAsync(10);
    printTextEditorSheet(createMockEditor(editorRoot, prose));
    await vi.advanceTimersByTimeAsync(10);

    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    editorRoot.remove();
  });
  describe("prepared frame (iOS needs print() inside the tap)", () => {
    it("builds the frame without printing, then prints synchronously on Print", async () => {
      const { editorRoot, prose } = buildEditorDom();
      try {
        const editor = createMockEditor(editorRoot, prose);
        prepareTextEditorPrint(editor);
        await vi.advanceTimersByTimeAsync(300);
        expect(printFrame()).toBeTruthy();
        expect(printSpy).not.toHaveBeenCalled();

        printTextEditorSheet(editor);
        // No await: the dialog opens in the same tick as the tap.
        expect(printSpy).toHaveBeenCalledTimes(1);
        expect(document.querySelectorAll("iframe")).toHaveLength(1);
      } finally {
        editorRoot.remove();
      }
    });

    it("rebuilds when the document changed after the menu opened", async () => {
      const { editorRoot, prose } = buildEditorDom();
      try {
        const editor = createMockEditor(editorRoot, prose);
        prepareTextEditorPrint(editor);
        await vi.advanceTimersByTimeAsync(300);
        prose.textContent = "Edited after the menu opened";
        (editor.state as { doc: unknown }).doc = {};

        printTextEditorSheet(editor);
        expect(printSpy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(300);
        expect(printSpy).toHaveBeenCalledTimes(1);
        expect(printFrame()!.contentDocument!.body.textContent).toContain("Edited after");
      } finally {
        editorRoot.remove();
      }
    });

    it("still prints synchronously when only the editor's DOM class changed (focus, carets)", async () => {
      const { editorRoot, prose } = buildEditorDom();
      try {
        prose.classList.add("ProseMirror-focused");
        const editor = createMockEditor(editorRoot, prose);
        prepareTextEditorPrint(editor);
        await vi.advanceTimersByTimeAsync(300);
        prose.classList.remove("ProseMirror-focused");

        printTextEditorSheet(editor);
        expect(printSpy).toHaveBeenCalledTimes(1);
      } finally {
        editorRoot.remove();
      }
    });

    it("does not print the live page when a pending build is superseded", async () => {
      const { editorRoot, prose } = buildEditorDom();
      try {
        const img = document.createElement("img");
        img.dataset.loading = "true";
        prose.appendChild(img);
        const editor = createMockEditor(editorRoot, prose);

        printTextEditorSheet(editor);
        await vi.advanceTimersByTimeAsync(100);
        delete img.dataset.loading;
        // Reopening the menu supersedes the print that was waiting.
        prepareTextEditorPrint(editor);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(window.print).not.toHaveBeenCalled();
      } finally {
        editorRoot.remove();
      }
    });

    it("a stale prepare does not remove the frame the Print tap is building", async () => {
      const { editorRoot, prose } = buildEditorDom();
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/x.css";
      document.head.appendChild(link);
      try {
        const img = document.createElement("img");
        img.dataset.loading = "true";
        prose.appendChild(img);
        const editor = createMockEditor(editorRoot, prose);

        prepareTextEditorPrint(editor);
        await vi.advanceTimersByTimeAsync(50);
        printTextEditorSheet(editor);
        await vi.advanceTimersByTimeAsync(70);
        delete img.dataset.loading;
        await vi.advanceTimersByTimeAsync(6_000);

        expect(printSpy).toHaveBeenCalledTimes(1);
        expect(window.print).not.toHaveBeenCalled();
      } finally {
        link.remove();
        editorRoot.remove();
      }
    });

    it("drops an unused frame when the menu closes", async () => {
      const { editorRoot, prose } = buildEditorDom();
      try {
        prepareTextEditorPrint(createMockEditor(editorRoot, prose));
        await vi.advanceTimersByTimeAsync(300);
        cancelPreparedTextEditorPrint();
        expect(printFrame()).toBeNull();
      } finally {
        editorRoot.remove();
      }
    });
  });
});

describe("waitForSheetImages", () => {
  it("gives up after the wait limit, so a failed image never blocks printing", async () => {
    vi.useFakeTimers();
    try {
      const surface = document.createElement("div");
      const img = document.createElement("img");
      img.dataset.loading = "true";
      surface.appendChild(img);
      let done = false;
      void waitForSheetImages(surface).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(PRINT_IMAGE_WAIT_MS - 500);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for an image without a source that is not loading (blocked or failed)", async () => {
    const surface = document.createElement("div");
    surface.appendChild(document.createElement("img"));
    await expect(waitForSheetImages(surface, 10)).resolves.toBeUndefined();
  });
});
