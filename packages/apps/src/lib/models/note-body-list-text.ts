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

/** Enough for several thousand notes plus recent edits; least recently used go first. */
export const NOTE_BODY_LIST_TEXT_CACHE_MAX = 10_000;

/**
 * Budget for the characters held (markdown key plus plain text per entry), so edit
 * versions of a long open note cannot pile up. A body over the budget is not kept.
 *
 * About 32 MB of UTF-16. It must hold one whole list: a list pass touches every
 * note in turn, and with least-recently-used eviction a list larger than the
 * budget misses on every note. The perf spike's 3,000 notes take about 11M.
 */
export const NOTE_BODY_LIST_TEXT_CACHE_MAX_CHARS = 16_000_000;

const cache = new Map<string, NoteBodyListText>();
let cachedChars = 0;

function entryChars(markdown: string, entry: NoteBodyListText): number {
  return markdown.length + entry.plainText.length;
}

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
  const chars = entryChars(markdown, entry);
  if (chars > NOTE_BODY_LIST_TEXT_CACHE_MAX_CHARS) return;
  while (
    cache.size > 0 &&
    (cache.size >= NOTE_BODY_LIST_TEXT_CACHE_MAX ||
      cachedChars + chars > NOTE_BODY_LIST_TEXT_CACHE_MAX_CHARS)
  ) {
    const oldest = cache.entries().next();
    if (oldest.done) break;
    const [key, value] = oldest.value;
    cache.delete(key);
    cachedChars -= entryChars(key, value);
  }
  cache.set(markdown, entry);
  cachedChars += chars;
}

/** Plain text and word count for `body`, computed at most once per distinct body. */
export function noteBodyListText(body: readonly string[] | undefined): NoteBodyListText {
  const markdown = noteBodyToMarkdown(body ?? []);
  const cached = cache.get(markdown);
  if (cached) {
    // Move to the end so eviction is least-recently-used.
    cache.delete(markdown);
    cache.set(markdown, cached);
    return cached;
  }
  const plainText = markdownToPlainText(markdown);
  const entry: NoteBodyListText = { plainText, wordCount: countWords(plainText) };
  remember(markdown, entry);
  return entry;
}

/** Test seam: forget every cached body. */
export function clearNoteBodyListTextCache(): void {
  cache.clear();
  cachedChars = 0;
}

/** Test seam: number of cached bodies. */
export function noteBodyListTextCacheSize(): number {
  return cache.size;
}

/** Test seam: characters held by the cached bodies. */
export function noteBodyListTextCacheChars(): number {
  return cachedChars;
}
