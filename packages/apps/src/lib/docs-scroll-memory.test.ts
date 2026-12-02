/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  DOCS_SCROLL_MAX_ENTRIES,
  DOCS_SCROLL_STORAGE_KEY,
  readDocsScroll,
  writeDocsScroll,
} from "@/lib/docs-scroll-memory";

afterEach(() => window.localStorage.clear());

describe("docs scroll memory", () => {
  it("returns what was saved for a document", () => {
    writeDocsScroll("/a.md", 400);
    expect(readDocsScroll("/a.md")).toBe(400);
    expect(readDocsScroll("/other.md")).toBeNull();
  });

  it("forgets a document that is back at the top", () => {
    writeDocsScroll("/a.md", 400);
    writeDocsScroll("/a.md", 0);
    expect(readDocsScroll("/a.md")).toBeNull();
  });

  it("ignores junk in storage", () => {
    window.localStorage.setItem(DOCS_SCROLL_STORAGE_KEY, "not json");
    expect(readDocsScroll("/a.md")).toBeNull();
    window.localStorage.setItem(
      DOCS_SCROLL_STORAGE_KEY,
      JSON.stringify({ "/a.md": { top: -5 }, "/b.md": { top: "x" } }),
    );
    expect(readDocsScroll("/a.md")).toBeNull();
    expect(readDocsScroll("/b.md")).toBeNull();
  });

  it("keeps the newest documents beyond the limit", () => {
    for (let i = 0; i <= DOCS_SCROLL_MAX_ENTRIES; i += 1) writeDocsScroll(`/d${i}.md`, 10 + i, i);
    expect(readDocsScroll("/d0.md")).toBeNull();
    expect(readDocsScroll(`/d${DOCS_SCROLL_MAX_ENTRIES}.md`)).toBe(10 + DOCS_SCROLL_MAX_ENTRIES);
  });
});
