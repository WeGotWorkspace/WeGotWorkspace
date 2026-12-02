import { useEffect } from "react";
import type { Editor } from "@tiptap/react";
import { readDocsScroll, writeDocsScroll } from "@/lib/docs-scroll-memory";
import { docsScrollportOf } from "@/docs-core/src/use-docs-outline-active";

/** How long to wait for the document to grow tall enough (it can still be loading). */
const RESTORE_GIVE_UP_MS = 4000;
const SAVE_DEBOUNCE_MS = 150;

/**
 * Keeps a document's scroll position on this device. It is put back once the document is tall
 * enough to reach it; if the person scrolls or clicks first, they keep control and nothing is
 * moved. The position is saved as they scroll, so leaving for another document or app loses
 * nothing.
 */
export function useDocsScrollMemory(editor: Editor | null, docPath: string | null | undefined) {
  useEffect(() => {
    if (!editor || editor.isDestroyed || !docPath) return;
    const port = docsScrollportOf(editor);
    const scroller: HTMLElement | Window =
      port === document.documentElement || port === document.scrollingElement ? window : port;
    const target = readDocsScroll(docPath) ?? 0;
    let restoring = target > 0;
    let lastTop = target;
    let frame = 0;
    let ownWrite = false;
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();

    const currentTop = () => port.scrollTop;
    const save = () => {
      if (restoring) return;
      writeDocsScroll(docPath, lastTop);
    };

    const tryRestore = () => {
      frame = 0;
      if (!restoring) return;
      const reachable = port.scrollHeight - port.clientHeight;
      if (reachable >= target - 1) {
        const before = port.scrollTop;
        // The write may dispatch `scroll` before it returns, so flag it first.
        ownWrite = true;
        port.scrollTop = target;
        // An unchanged offset fires no event; do not leave the flag for the next scroll.
        if (port.scrollTop === before) ownWrite = false;
        lastTop = target;
        restoring = false;
        return;
      }
      if (Date.now() - started > RESTORE_GIVE_UP_MS) {
        // Shorter than it was: stop trying, and keep the saved spot for the next visit.
        restoring = false;
        lastTop = target;
        return;
      }
      frame = requestAnimationFrame(tryRestore);
    };
    if (restoring) frame = requestAnimationFrame(tryRestore);

    const stopRestoring = () => {
      restoring = false;
    };
    const onScroll = () => {
      if (ownWrite) {
        ownWrite = false;
        return;
      }
      // Any other scroll (an outline click, say) wins over the pending restore.
      if (restoring) {
        restoring = false;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
      }
      lastTop = currentTop();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, SAVE_DEBOUNCE_MS);
    };
    const onHide = () => {
      clearTimeout(saveTimer);
      save();
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    for (const type of ["wheel", "touchstart", "keydown", "pointerdown"] as const) {
      port.addEventListener(type, stopRestoring, { passive: true });
    }
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      clearTimeout(saveTimer);
      // The document is already gone from the page here: save the last position seen.
      save();
      scroller.removeEventListener("scroll", onScroll);
      for (const type of ["wheel", "touchstart", "keydown", "pointerdown"] as const) {
        port.removeEventListener(type, stopRestoring);
      }
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [editor, docPath]);
}
