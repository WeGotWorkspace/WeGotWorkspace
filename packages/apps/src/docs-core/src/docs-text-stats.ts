import { type DocsOutlineItem, parseMarkdownOutlineLine } from "@/docs-core/src/docs-outline";

/** The footer counts and the outline of a document's source text. */
export type DocsTextStats = {
  /** Whitespace-separated runs, as `countWords` counts them on the whole text. */
  wordCount: number;
  /** UTF-16 code units, as `text.length`. */
  characterCount: number;
  /** As `parseMarkdownOutline` reads the whole text; empty when the outline is off. */
  outline: DocsOutlineItem[];
};

/** What one part contributes, read once per part string. */
type PartStats = {
  length: number;
  /** Runs of non-whitespace inside the part. */
  words: number;
  startsInWord: boolean;
  endsInWord: boolean;
  /** Text before the first newline; the whole part when it has none. */
  head: string;
  /** Text after the last newline; null when the part has none. */
  tail: string | null;
  tailItem: DocsOutlineItem | null;
  /** Outline entries of the whole lines between the first and the last newline. */
  inner: DocsOutlineItem[];
};

const WORD_RUN = /\S+/g;
const STARTS_IN_WORD = /^\S/;
const ENDS_IN_WORD = /\S$/;

function countRuns(text: string): number {
  WORD_RUN.lastIndex = 0;
  let runs = 0;
  while (WORD_RUN.exec(text)) runs += 1;
  return runs;
}

function readPart(part: string): PartStats {
  const first = part.indexOf("\n");
  const last = first < 0 ? -1 : part.lastIndexOf("\n");
  const inner: DocsOutlineItem[] = [];
  if (first >= 0 && last > first) {
    for (const line of part.slice(first + 1, last).split("\n")) {
      const item = parseMarkdownOutlineLine(line);
      if (item) inner.push(item);
    }
  }
  const tail = first < 0 ? null : part.slice(last + 1);
  return {
    length: part.length,
    words: countRuns(part),
    startsInWord: STARTS_IN_WORD.test(part),
    endsInWord: ENDS_IN_WORD.test(part),
    head: first < 0 ? part : part.slice(0, first),
    tail,
    tailItem: tail === null ? null : parseMarkdownOutlineLine(tail),
    inner,
  };
}

/**
 * Word count, character count and outline of text given in parts, kept per part.
 *
 * The result is the same as reading the joined text whole: `countWords(text)`,
 * `text.length` and `parseMarkdownOutline(text)`. A word or a line that runs across a
 * part boundary is joined here as it would be in the text. The parts of a document that
 * did not change since the last call are the same string objects, so only edited parts
 * are read again: on a long document one key press costs one block, not the whole text
 * (#3308 follow-up, spike recommendation 1).
 */
export class DocsTextStatsCache {
  private known = new Map<string, PartStats>();

  read(parts: readonly string[], withOutline: boolean): DocsTextStats {
    const previous = this.known;
    const next = new Map<string, PartStats>();
    let wordCount = 0;
    let characterCount = 0;
    let endsInWord = false;
    const outline: DocsOutlineItem[] = [];
    // The line still open at the end of the parts read so far; its outline entry while it
    // is one part's tail as it was read (undefined once other text joined it).
    let carry = "";
    let carryItem: DocsOutlineItem | null | undefined = null;

    for (const part of parts) {
      let stats = next.get(part) ?? previous.get(part);
      if (!stats) stats = readPart(part);
      next.set(part, stats);
      if (stats.length === 0) continue;
      characterCount += stats.length;
      wordCount += stats.words - (endsInWord && stats.startsInWord ? 1 : 0);
      endsInWord = stats.endsInWord;
      if (!withOutline) continue;
      if (stats.tail === null) {
        carry += stats.head;
        carryItem = undefined;
        continue;
      }
      const item =
        stats.head === "" && carryItem !== undefined
          ? carryItem
          : parseMarkdownOutlineLine(carry + stats.head);
      if (item) outline.push(item);
      for (const entry of stats.inner) outline.push(entry);
      carry = stats.tail;
      carryItem = stats.tailItem;
    }
    if (withOutline) {
      const item = carryItem !== undefined ? carryItem : parseMarkdownOutlineLine(carry);
      if (item) outline.push(item);
    }
    this.known = next;
    return { wordCount, characterCount, outline };
  }
}
