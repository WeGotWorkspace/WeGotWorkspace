import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { DocsTextStatsCache, type DocsTextStats } from "@/docs-core/src/docs-text-stats";
import type { DocsOutlineItem } from "@/docs-core/src/docs-outline";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { serializeMarkdownPartsByBlock } from "@/text-editor-core/src/text-editor-markdown-blocks";
import {
  editorHasPendingTrackChanges,
  getAcceptedTextEditorContent,
} from "@/text-editor-core/src/text-editor-track-changes";

const EMPTY: DocsTextStats = { wordCount: 0, characterCount: 0, outline: [] };

/**
 * The document's source text in parts that join to `getAcceptedTextEditorContent`:
 * per block for Markdown without pending suggestions, else the whole text as one part.
 */
export function docsSourceParts(
  editor: Editor,
  format: TextEditorContentFormat,
): readonly string[] {
  if (format === "markdown" && !editorHasPendingTrackChanges(editor)) {
    const parts = serializeMarkdownPartsByBlock(editor);
    if (parts) return parts;
  }
  return [getAcceptedTextEditorContent(editor, format)];
}

function sameOutline(a: readonly DocsOutlineItem[], b: readonly DocsOutlineItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].level !== b[i].level || a[i].text !== b[i].text) return false;
  }
  return true;
}

/**
 * Word count, character count and outline of the editor's saved text, the same numbers as
 * reading `getAcceptedTextEditorContent` whole. Read per top-level block with a cache, and
 * once per burst of edits after the transaction, so a key press in a long document does
 * not rebuild and scan the whole text (#3308 follow-up). `refresh` reads again now.
 * While `viewSource` is open the editor is not read on its own: the source text is what is
 * saved, so the caller counts it with `countSource`, and the editor is read again when it
 * closes. `refresh` always reads the editor, for a document replaced from outside, and a newly set
 * editor is read once even while source view is open.
 */
export function useDocsTextStats(
  editor: Editor | null,
  format: TextEditorContentFormat,
  withOutline: boolean,
  viewSource = false,
): { stats: DocsTextStats; refresh: () => void; countSource: (text: string) => void } {
  const [stats, setStats] = useState<DocsTextStats>(EMPTY);
  const cacheRef = useRef<DocsTextStatsCache | null>(null);

  const apply = useCallback(
    (parts: readonly string[]) => {
      cacheRef.current ??= new DocsTextStatsCache();
      const next = cacheRef.current.read(parts, withOutline);
      setStats((prev) => {
        const outline = sameOutline(prev.outline, next.outline) ? prev.outline : next.outline;
        if (
          prev.wordCount === next.wordCount &&
          prev.characterCount === next.characterCount &&
          outline === prev.outline
        ) {
          return prev;
        }
        return { ...next, outline };
      });
    },
    [withOutline],
  );

  const refresh = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    apply(docsSourceParts(editor, format));
  }, [apply, editor, format]);

  const viewSourceRef = useRef(viewSource);
  viewSourceRef.current = viewSource;

  const countSource = useCallback((text: string) => apply([text]), [apply]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      setStats(EMPTY);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        if (!viewSourceRef.current) refresh();
      }, 0);
    };
    // A new editor is read once even with source view open, nothing else counts it then.
    if (viewSourceRef.current) refresh();
    editor.on("transaction", schedule);
    return () => {
      editor.off("transaction", schedule);
      if (timer !== null) clearTimeout(timer);
    };
  }, [editor, refresh]);

  // Outside source view, read on a new editor and again when source view closes.
  useEffect(() => {
    if (!viewSource) refresh();
  }, [refresh, viewSource]);

  return { stats, refresh, countSource };
}
