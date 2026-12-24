import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";

const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";
/** Where the reading line sits in the scrollport, from the top: below the floating bar. */
const READING_LINE = 0.28;
/** After a click the page is still scrolling to the heading: this long the choice stands. */
const PIN_SETTLE_MS = 800;
/** Once settled, scrolling further than this lets the reading position take over again. */
const PIN_RELEASE_PX = 60;

/** The scrollport the document sits in (Docs: the sheet's fill), else the page itself. */
export function docsScrollportOf(editor: Editor): HTMLElement {
  const dom = editor.view.dom as HTMLElement;
  return (
    dom.closest<HTMLElement>(".text-editor-sheet--fill") ??
    (document.scrollingElement as HTMLElement | null) ??
    document.documentElement
  );
}

/** Index of the heading the reader is in: the last one above the reading line. */
export function activeHeadingIndex(editor: Editor): number | null {
  const headings = Array.from(editor.view.dom.querySelectorAll<HTMLElement>(HEADING_SELECTOR));
  if (headings.length === 0) return null;
  const port = docsScrollportOf(editor);
  const portRect = port.getBoundingClientRect();
  const atBottom =
    port.scrollTop + port.clientHeight >= port.scrollHeight - 2 && port.scrollTop > 0;
  if (atBottom) return headings.length - 1;
  const line = portRect.top + port.clientHeight * READING_LINE;
  let active = 0;
  for (let index = 0; index < headings.length; index += 1) {
    if (headings[index]!.getBoundingClientRect().top <= line) active = index;
    else break;
  }
  return active;
}

/**
 * Which outline row is current: it follows the scroll (the heading you are reading), and a
 * click on a row holds until the page has arrived there and the reader scrolls on.
 * (The first heading counts before any heading is above the line, so a row is always lit.)
 */
export function useDocsOutlineActive(editor: Editor | null, headingCount: number) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const pin = useRef<{ index: number; until: number; scrollTop: number } | null>(null);

  const measure = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    const pinned = pin.current;
    if (pinned) {
      const port = docsScrollportOf(editor);
      if (Date.now() < pinned.until) {
        pinned.scrollTop = port.scrollTop;
        setActiveIndex(pinned.index);
        return;
      }
      if (Math.abs(port.scrollTop - pinned.scrollTop) <= PIN_RELEASE_PX) {
        setActiveIndex(pinned.index);
        return;
      }
      pin.current = null;
    }
    setActiveIndex(activeHeadingIndex(editor));
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      setActiveIndex(null);
      return;
    }
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const port = docsScrollportOf(editor);
    const scrollTarget: HTMLElement | Window =
      port === document.documentElement || port === document.scrollingElement ? window : port;
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    editor.on("update", schedule);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scrollTarget.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      editor.off("update", schedule);
    };
  }, [editor, measure, headingCount]);

  /** A row was chosen: light it now, and keep it while the page scrolls there. */
  const pinIndex = useCallback(
    (index: number) => {
      const port = editor && !editor.isDestroyed ? docsScrollportOf(editor) : null;
      pin.current = {
        index,
        until: Date.now() + PIN_SETTLE_MS,
        scrollTop: port?.scrollTop ?? 0,
      };
      setActiveIndex(index);
    },
    [editor],
  );

  return { activeIndex, pinIndex };
}
