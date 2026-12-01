import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";

/**
 * The number of pages the editor draws, or null while there are no pages (no paper
 * chosen). Each page ends in one footer the pagination draws, so the count is theirs.
 * Re-read a frame after an edit or a resize, once the layout has settled.
 */
export function useDocsPageCount(editor: Editor | null, paged: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !paged) {
      setCount(null);
      return;
    }
    let frame = 0;
    const read = () => {
      if (editor.isDestroyed) return;
      const pages = editor.view.dom.querySelectorAll(".rm-page-footer").length;
      setCount(pages > 0 ? pages : null);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    };
    schedule();
    editor.on("update", schedule);
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(editor.view.dom);
    return () => {
      cancelAnimationFrame(frame);
      editor.off("update", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [editor, paged]);

  return count;
}
