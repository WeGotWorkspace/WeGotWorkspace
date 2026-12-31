import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { textEditorPageEngineSnapshot } from "@/text-editor-core/src/text-editor-page-engine";

/**
 * The number of pages the editor draws, or null while there are no pages (no paper
 * chosen, or not laid out yet). Read from the page engine after every transaction: an
 * edit, and the engine's own redraws when a late image or font moves a break.
 */
export function useDocsPageCount(editor: Editor | null, paged: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !paged) {
      setCount(null);
      return;
    }
    const read = () => {
      if (editor.isDestroyed) return;
      const pages = textEditorPageEngineSnapshot(editor)?.pageCount ?? 0;
      setCount(pages > 0 ? pages : null);
    };
    read();
    editor.on("transaction", read);
    return () => {
      editor.off("transaction", read);
    };
  }, [editor, paged]);

  return count;
}
