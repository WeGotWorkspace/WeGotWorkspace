import { afterEach, describe, expect, it } from "vitest";
import { markdownToPlainText, noteBodyToMarkdown } from "@/lib/models/note-body-markdown";
import {
  NOTE_BODY_LIST_TEXT_CACHE_MAX,
  clearNoteBodyListTextCache,
  noteBodyListText,
  noteBodyListTextCacheSize,
} from "@/lib/models/note-body-list-text";

/** Bodies with markdown, odd whitespace and placeholders; one string per paragraph. */
const BODIES: ReadonlyArray<readonly [name: string, body: string[]]> = [
  ["no paragraphs", []],
  ["one empty paragraph", [""]],
  ["whitespace only", ["   ", "\t\n "]],
  ["plain prose", ["Just a plain sentence."]],
  ["several paragraphs", ["First one.", "Second  one\nwraps.", "Third."]],
  ["headings and lists", ["## Now reading", "- **bold** item", "1. *Shape Up*\n2. `code`"]],
  ["task list", ["- [ ] open\n- [x] done"]],
  ["links and images", ["See [the docs](https://example.com) and ![alt](a.png)"]],
  ["fence across paragraphs", ["```js\nconst x = 1;", "const y = 2;\n```", "after"]],
  ["html across paragraphs", ["<div", "class='x'>inside</div> text"]],
  ["hard breaks", ["line one\\\nline two\\"]],
  ["unicode spaces", ["a\u00a0b\u2003c\u3000d\u2028e\ufefff"]],
  ["only markup", ["---", "**", "- "]],
  ["placeholder text", ["Untitled"]],
  ["long body", [Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ")]],
];

/** The derivation before the cache: full conversion, then split on whitespace. */
function reference(body: string[]): { plainText: string; wordCount: number } {
  const plainText = markdownToPlainText(noteBodyToMarkdown(body));
  return { plainText, wordCount: plainText.split(/\s+/).filter(Boolean).length };
}

afterEach(() => {
  clearNoteBodyListTextCache();
});

describe("noteBodyListText", () => {
  it.each(BODIES)("matches the full conversion for %s", (_name, body) => {
    expect(noteBodyListText(body)).toEqual(reference(body));
  });

  it("treats a missing body as empty", () => {
    expect(noteBodyListText(undefined)).toEqual({ plainText: "", wordCount: 0 });
  });

  it("reuses the result for a body with the same content", () => {
    const first = noteBodyListText(["# Title", "Some *text* here."]);
    const second = noteBodyListText(["# Title", "Some *text* here."]);
    expect(second).toBe(first);
    expect(noteBodyListTextCacheSize()).toBe(1);
  });

  it("derives again when the body changes", () => {
    const before = noteBodyListText(["Some text"]);
    const after = noteBodyListText(["Some text", "more"]);
    expect(after).not.toBe(before);
    expect(after).toEqual({ plainText: "Some text more", wordCount: 3 });
  });

  it("keys on the joined markdown, so paragraph splits that join alike share a result", () => {
    expect(noteBodyListText(["a", "b"])).toBe(noteBodyListText(["a\n\nb"]));
  });

  it("keeps at most the cache limit and forgets the oldest body first", () => {
    const oldest = noteBodyListText(["body 0"]);
    for (let i = 1; i <= NOTE_BODY_LIST_TEXT_CACHE_MAX; i += 1) noteBodyListText([`body ${i}`]);
    expect(noteBodyListTextCacheSize()).toBe(NOTE_BODY_LIST_TEXT_CACHE_MAX);
    const again = noteBodyListText(["body 0"]);
    expect(again).not.toBe(oldest);
    expect(again).toEqual(oldest);
  });
});
