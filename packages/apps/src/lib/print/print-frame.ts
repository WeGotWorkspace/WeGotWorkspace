// Print from a hidden frame (shared by Docs, Notes and Sheets): the page itself never
// changes, and the frame can be built ahead of the tap. iOS Safari only opens the print
// dialog without "automatic printing is blocked" when `print()` runs inside the tap, so a
// caller prepares the frame early (menu or dialog opens) and prints synchronously on tap.

/** How long print waits for the print frame's stylesheets before printing anyway. */
export const PRINT_STYLES_WAIT_MS = 5_000;

/** How long a printed frame stays, if no later print replaces it first. */
export const PRINT_FRAME_LIFETIME_MS = 10 * 60_000;

/** `createPrintFrame` could not make a frame document. */
export const NO_FRAME_DOCUMENT = "no-frame-document";

let activePrintFrame: HTMLIFrameElement | null = null;

export function removePrintFrame(frame: HTMLIFrameElement | null) {
  frame?.remove();
  if (activePrintFrame === frame) activePrintFrame = null;
}

export function removeActivePrintFrame() {
  removePrintFrame(activePrintFrame);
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
export function copyStyles(from: Document, into: Document): Promise<void>[] {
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

/**
 * A fresh hidden frame with an empty document; the previous print frame goes. Not
 * `display:none`, not 0x0 and not off screen: iOS Safari prints a frame at its own size, and
 * a 0x0 frame prints a blank page. A page-wide frame in the viewport, invisible, is laid out
 * and unseen. Keep it shorter than the printable area (page minus the @page margins,
 * ~912px on Letter): a taller frame spills onto a second, empty page (tested on iOS: 900px
 * prints one page, 1056px two).
 */
export function createPrintFrame(
  html = "<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>",
): { frame: HTMLIFrameElement; doc: Document; win: Window } | typeof NO_FRAME_DOCUMENT {
  removeActivePrintFrame();
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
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
  doc.write(html);
  doc.close();
  return { frame, doc, win };
}

/** Wait until the frame has laid out: fonts, then two animation frames. */
export async function settleFrame(doc: Document, win: Window): Promise<void> {
  await doc.fonts?.ready;
  const raf = win.requestAnimationFrame?.bind(win) ?? requestAnimationFrame;
  await new Promise<void>((resolve) => raf(() => raf(() => resolve())));
}

/** Open the print dialog for a ready frame. Call it inside the tap when you can (iOS). */
export function printFrame(frame: HTMLIFrameElement) {
  const win = frame.contentWindow;
  if (!win) return removePrintFrame(frame);
  // Keep the frame alive after `print()` returns. iOS renders the print preview after
  // `print()` returns and may fire `afterprint` right away, so removing the frame then
  // leaves a blank sheet. It goes at the next print or dialog open, or after a long wait.
  window.setTimeout(() => removePrintFrame(frame), PRINT_FRAME_LIFETIME_MS);
  win.focus();
  win.print();
}

/**
 * Builds a frame; resolves the frame when ready, {@link NO_FRAME_DOCUMENT} when the browser
 * gave no frame document, `null` when cancelled. `cancelled()` turns true once superseded.
 */
export type BuildPrintFrame = (
  cancelled: () => boolean,
) => Promise<HTMLIFrameElement | typeof NO_FRAME_DOCUMENT | null>;

type Prepared<Key> = { key: Key; frame: HTMLIFrameElement | null };

/**
 * One print slot: `prepare` builds a frame ahead of the tap, `print` prints it synchronously
 * when `isCurrent(prepared key, key now)` still holds (else builds and prints the async way),
 * `discard` drops an unused frame. `key` is whatever tells "still the same content" (a
 * document, the options).
 */
export function createPrintSlot<Key>(isCurrent: (prepared: Key, now: Key) => boolean) {
  let prepared: Prepared<Key> | null = null;

  const discard = () => {
    if (prepared?.frame) removePrintFrame(prepared.frame);
    prepared = null;
  };

  const prepare = (key: Key, build: BuildPrintFrame) => {
    discard();
    const entry: Prepared<Key> = { key, frame: null };
    prepared = entry;
    void build(() => prepared !== entry)
      .then((built) => {
        const frame = built instanceof HTMLIFrameElement ? built : null;
        if (frame && prepared !== entry) {
          removePrintFrame(frame);
          return;
        }
        entry.frame = frame;
      })
      .catch(() => undefined);
  };

  const print = (key: Key, build: BuildPrintFrame) => {
    const entry = prepared;
    if (entry?.frame?.isConnected && isCurrent(entry.key, key)) {
      prepared = null;
      printFrame(entry.frame);
      return;
    }
    discard();
    void build(() => false)
      .then((frame) => {
        if (frame === NO_FRAME_DOCUMENT) window.print();
        else if (frame) printFrame(frame);
      })
      .catch(() => removeActivePrintFrame());
  };

  return { prepare, print, discard };
}
