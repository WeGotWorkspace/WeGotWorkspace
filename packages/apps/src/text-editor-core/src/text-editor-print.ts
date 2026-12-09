import type { Editor } from "@tiptap/core";
import { readTextEditorSheetPaddingToken } from "@/text-editor-core/src/text-editor-sheet-margin";
import { readTextEditorProseFontSizeToken } from "@/text-editor-core/src/text-editor-prose-font";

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

/** How long print waits for the print frame's stylesheets before printing anyway. */
const PRINT_STYLES_WAIT_MS = 5_000;

/** How long a printed frame stays, if no later print replaces it first. */
const PRINT_FRAME_LIFETIME_MS = 10 * 60_000;

let activePrintFrame: HTMLIFrameElement | null = null;

function removePrintFrame(frame: HTMLIFrameElement | null) {
  frame?.remove();
  if (activePrintFrame === frame) activePrintFrame = null;
}

/** Wait for a stylesheet to load, or for the limit: a failed sheet never blocks printing. */
function stylesheetSettled(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve) => {
    const done = () => resolve();
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
    window.setTimeout(done, PRINT_STYLES_WAIT_MS);
  });
}

/** The page's own styles, copied into the print frame (same rules, same cascade). */
function copyStyles(from: Document, into: Document): Promise<void>[] {
  const pending: Promise<void>[] = [];
  for (const node of from.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')) {
    const copy = into.importNode(node, true) as HTMLElement;
    if (copy instanceof HTMLLinkElement && node instanceof HTMLLinkElement) {
      copy.href = node.href;
      pending.push(stylesheetSettled(copy));
    }
    into.head.appendChild(copy);
  }
  return pending;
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

/** `buildPrintFrame` could not create a frame document; `null` means it was superseded. */
const NO_FRAME_DOCUMENT = "no-frame-document";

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
  removePrintFrame(activePrintFrame);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Not `display:none`, not 0x0 and not off screen: iOS Safari prints a frame at its own
  // size, and the print CSS sizes every ancestor `width: 100%`, so a 0x0 frame prints a
  // blank page. A page-wide frame in the viewport, invisible, is laid out and unseen. Keep it shorter
  // than the printable area (page minus the @page margins, ~912px on Letter): a taller
  // frame spills onto a second, empty page (tested on iOS: 900px prints one page, 1056px two).
  frame.style.cssText =
    "position:fixed;right:0;bottom:0;width:816px;height:900px;border:0;opacity:0;pointer-events:none;";
  activePrintFrame = frame;
  document.body.appendChild(frame);

  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    removePrintFrame(frame);
    return NO_FRAME_DOCUMENT;
  }

  doc.open();
  doc.write("<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>");
  doc.close();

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
  html.style.setProperty(PRINT_PROSE_FONT_SIZE_VAR, readTextEditorProseFontSizeToken(editorRoot));
  doc.body.className =
    `${document.body.className.replace(PRINT_BODY_CLASS, "")} ${PRINT_BODY_CLASS}`.trim();

  const styles = copyStyles(document, doc);

  // The sheet under copies of its ancestors, outermost first.
  const sheet = surface.cloneNode(true) as HTMLElement;
  sheet.classList.add(PRINT_SURFACE_CLASS);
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
  await doc.fonts?.ready;
  const raf = win.requestAnimationFrame?.bind(win) ?? requestAnimationFrame;
  await new Promise<void>((resolve) => raf(() => raf(() => resolve())));
  return frame.isConnected ? frame : null;
}

/** Open the print dialog for a ready frame. Call it inside the tap when you can (iOS). */
function printFrame(frame: HTMLIFrameElement) {
  const win = frame.contentWindow;
  if (!win) return removePrintFrame(frame);
  // Keep the frame alive after `print()` returns. iOS renders the print preview after
  // `print()` returns and may fire `afterprint` right away, so removing the frame then
  // leaves a blank sheet. It goes at the next print or menu open, or after a long wait.
  window.setTimeout(() => removePrintFrame(frame), PRINT_FRAME_LIFETIME_MS);
  win.focus();
  win.print();
}

export type PrintOptions = {
  /** A title kept outside the editor (a note's): printed as the first line of the sheet. */
  title?: string;
  /** `@page` margin, for a host whose editor carries no sheet padding. */
  pageMargin?: string;
};

type PreparedPrint = {
  doc: Editor["state"]["doc"];
  title: string;
  pageMargin: string;
  frame: HTMLIFrameElement | null;
};

let prepared: PreparedPrint | null = null;

/** ProseMirror docs are immutable, so identity is an exact, cheap "unchanged" check. */
function isCurrentPrint(entry: PreparedPrint, editor: Editor, options?: PrintOptions): boolean {
  return (
    entry.doc === editor.state.doc &&
    entry.title === (options?.title ?? "") &&
    entry.pageMargin === (options?.pageMargin ?? "")
  );
}

function discardPrepared() {
  if (prepared?.frame) removePrintFrame(prepared.frame);
  prepared = null;
}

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
  discardPrepared();
  const entry: PreparedPrint = {
    doc: editor.state.doc,
    title: options?.title ?? "",
    pageMargin: options?.pageMargin ?? "",
    frame: null,
  };
  prepared = entry;
  const cancelled = () => prepared !== entry || !surface.isConnected;
  void waitForSheetImages(surface, PRINT_IMAGE_WAIT_MS, cancelled)
    .then(() =>
      !cancelled() ? buildPrintFrame(surface, surface.closest(".text-editor"), options) : null,
    )
    .then((built) => {
      const frame = built instanceof HTMLIFrameElement ? built : null;
      if (frame && prepared !== entry) {
        removePrintFrame(frame);
        return null;
      }
      entry.frame = frame;
      return frame;
    })
    .catch(() => null);
}

/** Drop a frame built by {@link prepareTextEditorPrint} that was not used (menu closed). */
export function cancelPreparedTextEditorPrint() {
  discardPrepared();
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
  const entry = prepared;
  if (entry?.frame?.isConnected && isCurrentPrint(entry, editor, options)) {
    prepared = null;
    printFrame(entry.frame);
    return;
  }
  discardPrepared();
  const editorRoot = surface.closest(".text-editor");
  const cancelled = () => !surface.isConnected;
  void waitForSheetImages(surface, PRINT_IMAGE_WAIT_MS, cancelled)
    .then(() => (cancelled() ? null : buildPrintFrame(surface, editorRoot, options)))
    .then((frame) => {
      if (frame === NO_FRAME_DOCUMENT) window.print();
      else if (frame) printFrame(frame);
    })
    .catch(() => removePrintFrame(activePrintFrame));
}
