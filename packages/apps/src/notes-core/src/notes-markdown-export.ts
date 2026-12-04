import type { Editor } from "@tiptap/core";
import { getAcceptedTextEditorContent } from "@/text-editor-core/src/text-editor-track-changes";
import { docsExportFileName } from "@/text-editor-core/src/export/docs-export-file-name";
import { triggerBrowserBlobDownload } from "@/lib/offline/docs/docs-offline-download";

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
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
