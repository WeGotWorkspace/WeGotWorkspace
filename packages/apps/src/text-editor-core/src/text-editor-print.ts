import type { Editor } from "@tiptap/core";
import {
  copyStyles,
  createPrintFrame,
  createPrintSlot,
  NO_FRAME_DOCUMENT,
  settleFrame,
  type BuildPrintFrame,
} from "@/lib/print/print-frame";
import { readTextEditorSheetPaddingToken } from "@/text-editor-core/src/text-editor-sheet-margin";
import { readTextEditorProseFontSizeToken } from "@/text-editor-core/src/text-editor-prose-font";
import { stripPageEngineDrawing } from "@/text-editor-core/src/text-editor-page-engine-render";

const PRINT_BODY_CLASS = "text-editor-print-active";
const PRINT_SURFACE_CLASS = "text-editor-sheet__surface--print";
/** Set on the print frame's `html` so `@page` can read the sheet padding token. */
const PRINT_PAGE_MARGIN_VAR = "--text-editor-print-page-margin";
/** Set on the print frame's `html` so print typography matches the on-screen prose scale. */
const PRINT_PROSE_FONT_SIZE_VAR = "--text-editor-print-prose-font-size";

function findPrintSurface(editor: Editor): HTMLElement | null {
  const editorRoot = editor.view.dom.closest(".text-editor");
  if (!editorRoot) return null;

  // Always print the formatted WYSIWYG sheet — never the Markdown/HTML source pane.
  const formattedSurface = editorRoot.querySelector<HTMLElement>(
    ".text-editor__formatted .text-editor-sheet__surface",
  );
  if (formattedSurface) return formattedSurface;

  return editorRoot.querySelector<HTMLElement>(".text-editor-sheet__surface");
}

/** How long print waits for Drive images that are still loading. */
export const PRINT_IMAGE_WAIT_MS = 15_000;
const PRINT_IMAGE_POLL_MS = 100;

function imagePending(img: HTMLImageElement): boolean {
  if (img.dataset.loading === "true") return true;
  // A lazy image off screen does not load in the editor; the print copy loads it (eager).
  if (img.getAttribute("loading") === "lazy") return false;
  return img.hasAttribute("src") && !img.complete;
}

/** Resolve once no image in the sheet is loading, `cancelled()` is true, or after `timeoutMs`. */
export function waitForSheetImages(
  surface: HTMLElement,
  timeoutMs = PRINT_IMAGE_WAIT_MS,
  cancelled: () => boolean = () => false,
): Promise<void> {
  const pending = () => Array.from(surface.querySelectorAll("img")).some(imagePending);
  if (!pending()) return Promise.resolve();
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const check = () => {
      if (cancelled() || !pending() || Date.now() >= deadline) resolve();
      else window.setTimeout(check, PRINT_IMAGE_POLL_MS);
    };
    window.setTimeout(check, PRINT_IMAGE_POLL_MS);
  });
}

/** A bare copy of `source`: class, data attributes and custom properties (no layout styles). */
function shallowCopy(source: Element, into: Document): HTMLElement {
  const copy = into.createElement("div");
  copy.className = source.className;
  // Marks the copy as page chrome: print CSS drops its fill, so the paper stays white.
  copy.dataset.printShell = "";
  for (const attr of Array.from(source.attributes)) {
    if (attr.name.startsWith("data-")) copy.setAttribute(attr.name, attr.value);
  }
  const style = (source as HTMLElement).style;
  if (style) {
    for (const name of Array.from(style)) {
      if (name.startsWith("--")) copy.style.setProperty(name, style.getPropertyValue(name));
    }
  }
  return copy;
}

/**
 * Print the editor sheet in its own hidden frame, so the page itself never changes:
 * no switch to light mode, no print-only layout on the live document. The frame holds
 * a copy of the sheet under copies of its ancestors (so every selector that styles it
 * still matches), the page's stylesheets, and the light theme (paper is white).
 */
async function buildPrintFrame(
  surface: HTMLElement,
  editorRoot: Element | null,
  options: PrintOptions | undefined,
): Promise<HTMLIFrameElement | typeof NO_FRAME_DOCUMENT | null> {
  const made = createPrintFrame();
  if (made === NO_FRAME_DOCUMENT) return NO_FRAME_DOCUMENT;
  const { frame, doc, win } = made;

  const root = document.documentElement;
  const html = doc.documentElement;
  html.lang = root.lang;
  html.className = `${root.className.replace(PRINT_BODY_CLASS, "")} ${PRINT_BODY_CLASS}`.trim();
  html.dataset.theme = "light";
  for (const name of Array.from(root.style)) {
    if (name.startsWith("--")) html.style.setProperty(name, root.style.getPropertyValue(name));
  }
  html.style.setProperty(
    PRINT_PAGE_MARGIN_VAR,
    options?.pageMargin ?? readTextEditorSheetPaddingToken(editorRoot),
  );
  // A page view prints in the size its pages are laid out in, whatever the window's width.
  const pageView = surface.querySelector(".text-editor-page-engine");
  html.style.setProperty(
    PRINT_PROSE_FONT_SIZE_VAR,
    readTextEditorProseFontSizeToken(pageView ?? editorRoot),
  );
  doc.body.className =
    `${document.body.className.replace(PRINT_BODY_CLASS, "")} ${PRINT_BODY_CLASS}`.trim();

  const styles = copyStyles(document, doc);

  // The sheet under copies of its ancestors, outermost first.
  const sheet = surface.cloneNode(true) as HTMLElement;
  sheet.classList.add(PRINT_SURFACE_CLASS);
  stripPageEngineDrawing(sheet);
  // Every page prints: the copy loads its images now, not when they would scroll into view.
  sheet.querySelectorAll("img").forEach((img) => img.setAttribute("loading", "eager"));
  const titleText = options?.title?.trim();
  if (titleText) {
    const titleEl = doc.createElement("h1");
    titleEl.className = "text-editor-print-title";
    titleEl.textContent = titleText;
    sheet.prepend(titleEl);
  }
  let inner: HTMLElement = sheet;
  for (let el = surface.parentElement; el && el !== document.body; el = el.parentElement) {
    const wrapper = shallowCopy(el, doc);
    wrapper.appendChild(inner);
    inner = wrapper;
  }
  doc.body.appendChild(inner);

  await Promise.all(styles);
  await waitForSheetImages(sheet, PRINT_IMAGE_WAIT_MS, () => !frame.isConnected);
  await settleFrame(doc, win);
  return frame.isConnected ? frame : null;
}

export type PrintOptions = {
  /** A title kept outside the editor (a note's): printed as the first line of the sheet. */
  title?: string;
  /** `@page` margin, for a host whose editor carries no sheet padding. */
  pageMargin?: string;
};

type PrintKey = { doc: Editor["state"]["doc"]; title: string; pageMargin: string };

const keyOf = (editor: Editor, options?: PrintOptions): PrintKey => ({
  doc: editor.state.doc,
  title: options?.title ?? "",
  pageMargin: options?.pageMargin ?? "",
});

/** ProseMirror docs are immutable, so identity is an exact, cheap "unchanged" check. */
const slot = createPrintSlot<PrintKey>(
  (a, b) => a.doc === b.doc && a.title === b.title && a.pageMargin === b.pageMargin,
);

/** Wait for Drive images, then build the frame; `null` once cancelled or unmounted. */
const builder =
  (surface: HTMLElement, options: PrintOptions | undefined): BuildPrintFrame =>
  async (cancelled) => {
    const stop = () => cancelled() || !surface.isConnected;
    await waitForSheetImages(surface, PRINT_IMAGE_WAIT_MS, stop);
    return stop() ? null : buildPrintFrame(surface, surface.closest(".text-editor"), options);
  };

/**
 * Build the print frame ahead of the tap (when the Print menu opens). iOS Safari only
 * opens the print dialog without its "automatic printing is blocked" prompt when
 * `print()` runs inside the tap itself; waiting for styles, images and fonts first
 * loses that. With a frame prepared, {@link printTextEditorSheet} prints synchronously.
 */
export function prepareTextEditorPrint(editor: Editor | null, options?: PrintOptions) {
  if (!editor) return;
  const surface = findPrintSurface(editor);
  if (!surface) return;
  slot.prepare(keyOf(editor, options), builder(surface, options));
}

/** Drop a frame built by {@link prepareTextEditorPrint} that was not used (menu closed). */
export function cancelPreparedTextEditorPrint() {
  slot.discard();
}

/** A menu's open-change handler: prepare the frame on open, drop it on close unused. */
export function printMenuOpenChange(editor: Editor | null, options?: PrintOptions) {
  return (open: boolean) =>
    open ? prepareTextEditorPrint(editor, options) : cancelPreparedTextEditorPrint();
}

/**
 * Print the editor sheet from a hidden frame (see {@link buildPrintFrame}). With a
 * current prepared frame it prints synchronously, inside the user's tap; otherwise it
 * waits for Drive images, builds the frame and prints. The print rules live in
 * `text-editor.css` under `@media print`.
 */
export function printTextEditorSheet(editor: Editor | null, options?: PrintOptions) {
  if (!editor) return;

  const surface = findPrintSurface(editor);
  if (!surface) {
    window.print();
    return;
  }
  slot.print(keyOf(editor, options), builder(surface, options));
}
