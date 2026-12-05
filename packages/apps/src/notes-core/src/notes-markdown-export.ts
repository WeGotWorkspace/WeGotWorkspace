import type { Editor } from "@tiptap/core";
import { getAcceptedTextEditorContent } from "@/text-editor-core/src/text-editor-track-changes";
import { docsExportFileName } from "@/text-editor-core/src/export/docs-export-file-name";
import type { Note } from "@/lib/models/note";
import { noteBodyToMarkdown } from "@/lib/models/note-body-markdown";
import { triggerBrowserBlobDownload } from "@/lib/offline/docs/docs-offline-download";

function quote(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
  return `"${escaped}"`;
}

/**
 * A note as a Markdown file: its title and tags as front matter (the two keys Markdown
 * import reads back, so an export imports as the same note), then the body.
 */
export function noteMarkdownFile(title: string, tags: readonly string[], body: string): string {
  const lines: string[] = [];
  if (title.trim()) lines.push(`title: ${quote(title.trim())}`);
  if (tags.length > 0) lines.push("tags:", ...tags.map((tag) => `  - ${quote(tag)}`));
  if (lines.length === 0) return body;
  return `---\n${lines.join("\n")}\n---\n\n${body}`;
}

export function downloadNoteAsMarkdown(editor: Editor, title: string, tags: readonly string[]) {
  const body = getAcceptedTextEditorContent(editor, "markdown");
  const blob = new Blob([noteMarkdownFile(title, tags, body)], {
    type: "text/markdown;charset=utf-8",
  });
  triggerBrowserBlobDownload(blob, docsExportFileName(title || "Untitled note", "md"));
}

/** `Quote.md`, then `Quote (2).md` for a second note with the same title. */
function uniqueFileName(title: string, taken: Set<string>): string {
  const base = docsExportFileName(title || "Untitled note", "md");
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = base.replace(/\.md$/, ` (${n}).md`);
  taken.add(name);
  return name;
}

/**
 * Selected notes as Markdown: one note is one `.md` file, several are a ZIP of them
 * (same file format as a single export, so each imports back as the same note).
 */
export async function downloadNotesAsMarkdown(notes: readonly Note[]): Promise<void> {
  if (notes.length === 0) return;
  const taken = new Set<string>();
  const files = notes.map((note) => ({
    name: uniqueFileName(note.title ?? "", taken),
    text: noteMarkdownFile(note.title ?? "", note.tags ?? [], noteBodyToMarkdown(note.body ?? [])),
  }));
  if (files.length === 1) {
    const blob = new Blob([files[0].text], { type: "text/markdown;charset=utf-8" });
    triggerBrowserBlobDownload(blob, files[0].name);
    return;
  }
  const { zipSync, strToU8 } = await import("fflate");
  const zipped = zipSync(Object.fromEntries(files.map((f) => [f.name, strToU8(f.text)])));
  triggerBrowserBlobDownload(
    new Blob([zipped as BlobPart], { type: "application/zip" }),
    "Notes.zip",
  );
}
