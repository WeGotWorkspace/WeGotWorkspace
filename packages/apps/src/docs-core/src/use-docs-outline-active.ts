import { useCallback, useEffect, useRef, useState } from "react";
import type { Node as PmNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";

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

const headingPositionsByDoc = new WeakMap<PmNode, number[]>();
/** Heading offsets inside a top-level list, quote or table (unchanged blocks keep their node). */
const headingOffsetsByBlock = new WeakMap<PmNode, number[]>();

function headingOffsetsIn(block: PmNode): number[] {
  let offsets = headingOffsetsByBlock.get(block);
  if (!offsets) {
    const found: number[] = [];
    block.descendants((node, pos) => {
      if (node.type.name === "heading") found.push(pos + 1);
      // A heading is a text block, and no text block holds one.
      return !node.isTextblock;
    });
    offsets = found;
    headingOffsetsByBlock.set(block, offsets);
  }
  return offsets;
}

/** Positions of every heading, in document order: the editor's `h1`–`h6`, without a DOM query. */
function headingPositions(doc: PmNode): number[] {
  const cached = headingPositionsByDoc.get(doc);
  if (cached) return cached;
  const positions: number[] = [];
  doc.forEach((block, offset) => {
    if (block.type.name === "heading") positions.push(offset);
    else if (!block.isTextblock && !block.isLeaf) {
      for (const inner of headingOffsetsIn(block)) positions.push(offset + inner);
    }
  });
  headingPositionsByDoc.set(doc, positions);
  return positions;
}

/**
 * Index of the heading the reader is in: the last one above the reading line. Headings come
 * in document order, so their tops rise with the index: a binary search measures a few of them
 * instead of querying and measuring every heading on each edit (#3308).
 */
export function activeHeadingIndex(editor: Editor): number | null {
  const positions = headingPositions(editor.state.doc);
  if (positions.length === 0) return null;
  const port = docsScrollportOf(editor);
  const atBottom =
    port.scrollTop + port.clientHeight >= port.scrollHeight - 2 && port.scrollTop > 0;
  if (atBottom) return positions.length - 1;
  const line = port.getBoundingClientRect().top + port.clientHeight * READING_LINE;
  const top = (index: number) => {
    const dom = editor.view.nodeDOM(positions[index]!);
    return dom instanceof HTMLElement ? dom.getBoundingClientRect().top : Number.POSITIVE_INFINITY;
  };
  // The first heading counts before any heading is above the line.
  let low = 0;
  let high = positions.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (top(mid) <= line) low = mid;
    else high = mid - 1;
  }
  return low;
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
