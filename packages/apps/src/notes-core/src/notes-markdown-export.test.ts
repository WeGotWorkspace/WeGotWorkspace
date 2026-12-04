import { describe, expect, it } from "vitest";
import { noteMarkdownFile } from "@/notes-core/src/notes-markdown-export";
import { splitFrontMatter } from "@/notes-core/src/notes-markdown-front-matter";

describe("noteMarkdownFile", () => {
  it("writes the title and tags as front matter above the body", () => {
    expect(noteMarkdownFile("Quote", ["a", "b"], "Hello")).toBe(
      '---\ntitle: "Quote"\ntags:\n  - "a"\n  - "b"\n---\n\nHello',
    );
  });

  it("round-trips through Markdown import", () => {
    const file = noteMarkdownFile('He said "hi" \\ ok', ["x y"], "Body text");
    const { frontMatter, body } = splitFrontMatter(file);
    expect(frontMatter).toEqual({ title: 'He said "hi" \\ ok', tags: ["x y"] });
    expect(body.trim()).toBe("Body text");
  });

  it("is just the body for an untitled, untagged note", () => {
    expect(noteMarkdownFile("  ", [], "Body")).toBe("Body");
  });
});
