import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";
import { escapeMarkdownHtml } from "@/lib/markdown-escape-html";
import "@/text-editor-core/src/text-editor.css";

/** A comment body, read-only: markdown with links that open; inline HTML shows as text. */
export function DocsCommentBody({ content }: { content: string }) {
  // useTextEditor applies `content` only on creation, so remount when it changes.
  return <DocsCommentBodyView key={content} content={content} />;
}

function DocsCommentBodyView({ content }: { content: string }) {
  const editor = useTextEditor({
    content: escapeMarkdownHtml(content),
    format: "markdown",
    editable: false,
    links: { linkify: true, openOnClick: true },
  });
  return <TextEditorSheet editor={editor} variant="inline" slashMenu={false} />;
}
