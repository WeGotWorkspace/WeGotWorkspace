import { lazy, Suspense, useMemo } from "react";
import { parseMarkdownDocument } from "@/markdown-view/src/markdown-view-model";
import { MarkdownViewSheet } from "@/markdown-view/src/markdown-view";
import { escapeMarkdownHtml } from "@/lib/markdown-escape-html";
import "@/text-editor-core/src/text-editor.css";

const TextEditorReadOnlyMarkdown = lazy(
  () => import("@/text-editor-core/src/text-editor-read-only-markdown"),
);

/** A comment body, read-only: markdown with links that open; inline HTML shows as text. */
export function DocsCommentBody({ content }: { content: string }) {
  const markdown = useMemo(() => escapeMarkdownHtml(content), [content]);
  const blocks = useMemo(() => parseMarkdownDocument(markdown), [markdown]);
  if (blocks) return <MarkdownViewSheet blocks={blocks} />;
  // A table, image or task list: the read-only editor draws it.
  return (
    <Suspense fallback={null}>
      <TextEditorReadOnlyMarkdown key={markdown} markdown={markdown} />
    </Suspense>
  );
}
