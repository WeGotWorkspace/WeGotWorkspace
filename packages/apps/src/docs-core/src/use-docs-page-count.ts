import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import {
  subscribeTextEditorPageEngine,
  textEditorPageEngineSnapshot,
} from "@/text-editor-core/src/text-editor-page-engine";

/**
 * The number of pages the editor draws, or null while there are no pages (no paper
 * chosen, or not laid out yet). Read from the page engine whenever it publishes: after an
 * edit, and after its own passes (first measure, late image or font) that run without a
 * transaction.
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
    // The engine redraws without a transaction, so it tells us itself when it publishes.
    const unsubscribe = subscribeTextEditorPageEngine(editor, read);
    return () => {
      unsubscribe();
    };
  }, [editor, paged]);

  return count;
}
