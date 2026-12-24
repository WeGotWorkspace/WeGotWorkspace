import { describe, expect, it, vi } from "vitest";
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

  it("round-trips a title that contains newlines", () => {
    const title = 'line one\nline "two"\r\\n end';
    const { frontMatter } = splitFrontMatter(noteMarkdownFile(title, [], "Body"));
    expect(frontMatter?.title).toBe(title);
  });

  it("is just the body for an untitled, untagged note", () => {
    expect(noteMarkdownFile("  ", [], "Body")).toBe("Body");
  });
});

describe("downloadNotesAsMarkdown", () => {
  const note = (id: string, title: string, body: string[]) =>
    ({ id, title, tags: ["t"], body, category: "Note", date: "", excerpt: "" }) as never;

  it("downloads one note as one .md file", async () => {
    const saved: { blob: Blob; name: string }[] = [];
    vi.doMock("@/lib/offline/docs/docs-offline-download", () => ({
      triggerBrowserBlobDownload: (blob: Blob, name: string) => saved.push({ blob, name }),
    }));
    vi.resetModules();
    const { downloadNotesAsMarkdown } = await import("@/notes-core/src/notes-markdown-export");
    await downloadNotesAsMarkdown([note("1", "Quote", ["Hello"])]);
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe("Quote.md");
    expect(await saved[0].blob.text()).toContain('title: "Quote"');
  });

  it("zips several notes, numbering equal titles", async () => {
    const saved: { blob: Blob; name: string }[] = [];
    vi.doMock("@/lib/offline/docs/docs-offline-download", () => ({
      triggerBrowserBlobDownload: (blob: Blob, name: string) => saved.push({ blob, name }),
    }));
    vi.resetModules();
    const { downloadNotesAsMarkdown } = await import("@/notes-core/src/notes-markdown-export");
    await downloadNotesAsMarkdown([note("1", "A", ["x"]), note("2", "A", ["y"])]);
    expect(saved[0].name).toBe("Notes.zip");
    const { unzipSync } = await import("fflate");
    const files = unzipSync(new Uint8Array(await saved[0].blob.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(["A (2).md", "A.md"]);
  });
});
