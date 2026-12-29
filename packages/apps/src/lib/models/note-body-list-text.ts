/**
 * Plain text and word count of a note body for the note list, derived once per
 * distinct body.
 *
 * Turning a body into plain text runs about twenty regular expressions over the
 * whole body. A Notes load enriches every note several times (offline cache,
 * server list, bootstrap merge), so the result is kept per body content: the
 * same markdown always gives the same text, and a changed body is a new key.
 */
import { markdownToPlainText, noteBodyToMarkdown } from "@/lib/models/note-body-markdown";

export type NoteBodyListText = {
  /** Body as one plain-text line (markdown stripped, whitespace collapsed, trimmed). */
  readonly plainText: string;
  /** Number of whitespace-separated words in {@link plainText}. */
  readonly wordCount: number;
};

/** Enough for several thousand notes plus recent edits; oldest entries go first. */
export const NOTE_BODY_LIST_TEXT_CACHE_MAX = 10_000;

const cache = new Map<string, NoteBodyListText>();

function countWords(plainText: string): number {
  if (!plainText) return 0;
  // `plainText` is trimmed and holds single spaces only, so words = spaces + 1.
  let count = 1;
  for (let at = plainText.indexOf(" "); at !== -1; at = plainText.indexOf(" ", at + 1)) {
    count += 1;
  }
  return count;
}

function remember(markdown: string, entry: NoteBodyListText): void {
  if (cache.size >= NOTE_BODY_LIST_TEXT_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(markdown, entry);
}

/** Plain text and word count for `body`, computed at most once per distinct body. */
export function noteBodyListText(body: readonly string[] | undefined): NoteBodyListText {
  const markdown = noteBodyToMarkdown(body ?? []);
  const cached = cache.get(markdown);
  if (cached) return cached;
  const plainText = markdownToPlainText(markdown);
  const entry: NoteBodyListText = { plainText, wordCount: countWords(plainText) };
  remember(markdown, entry);
  return entry;
}

/** Test seam: forget every cached body. */
export function clearNoteBodyListTextCache(): void {
  cache.clear();
}

/** Test seam: number of cached bodies. */
export function noteBodyListTextCacheSize(): number {
  return cache.size;
}
