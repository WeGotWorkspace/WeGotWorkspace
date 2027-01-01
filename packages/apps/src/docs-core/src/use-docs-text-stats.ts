import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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

export type DocsTextCounts = { wordCount: number; characterCount: number };

const NO_COUNTS: DocsTextCounts = { wordCount: 0, characterCount: 0 };

/**
 * The word and character count, outside React state: they change on almost every key, and only
 * the footer shows them. As state of the Docs workspace they rendered the whole workspace,
 * sidebar included, again on every key (#3308). Read with {@link useDocsTextCounts}.
 */
export class DocsTextCountsStore {
  private counts = NO_COUNTS;
  private readonly listeners = new Set<() => void>();

  get = (): DocsTextCounts => this.counts;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(next: DocsTextCounts) {
    if (
      next.wordCount === this.counts.wordCount &&
      next.characterCount === this.counts.characterCount
    ) {
      return;
    }
    this.counts = { wordCount: next.wordCount, characterCount: next.characterCount };
    for (const listener of this.listeners) listener();
  }
}

/** The counts of a {@link DocsTextCountsStore}; renders the caller when they change. */
export function useDocsTextCounts(store: DocsTextCountsStore): DocsTextCounts {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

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

function sameOutline(a: DocsOutlineItem[], b: DocsOutlineItem[]): boolean {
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
  const { outline, counts, refresh, countSource } = useDocsTextStatsStore(
    editor,
    format,
    withOutline,
    viewSource,
  );
  const { wordCount, characterCount } = useDocsTextCounts(counts);
  const stats = useMemo(
    () => ({ wordCount, characterCount, outline }),
    [wordCount, characterCount, outline],
  );
  return { stats, refresh, countSource };
}

/**
 * {@link useDocsTextStats} with the counts in a store: the caller renders again only when the
 * outline changes, and whatever shows the counts reads them with {@link useDocsTextCounts}.
 */
export function useDocsTextStatsStore(
  editor: Editor | null,
  format: TextEditorContentFormat,
  withOutline: boolean,
  viewSource = false,
): {
  outline: DocsOutlineItem[];
  counts: DocsTextCountsStore;
  refresh: () => void;
  countSource: (text: string) => void;
} {
  const [outline, setOutline] = useState<DocsOutlineItem[]>(EMPTY.outline);
  const [counts] = useState(() => new DocsTextCountsStore());
  const cacheRef = useRef<DocsTextStatsCache | null>(null);

  const apply = useCallback(
    (parts: readonly string[]) => {
      cacheRef.current ??= new DocsTextStatsCache();
      const next = cacheRef.current.read(parts, withOutline);
      setOutline((prev) => (sameOutline(prev, next.outline) ? prev : next.outline));
      counts.set(next);
    },
    [withOutline, counts],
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
      setOutline(EMPTY.outline);
      counts.set(NO_COUNTS);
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
  }, [editor, refresh, counts]);

  // Outside source view, read on a new editor and again when source view closes.
  useEffect(() => {
    if (!viewSource) refresh();
  }, [refresh, viewSource]);

  return { outline, counts, refresh, countSource };
}
