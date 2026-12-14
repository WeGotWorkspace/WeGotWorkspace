import type { Extensions } from "@tiptap/react";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";

/**
 * Markdown drawn by a read-only editor, for the few bodies the light renderer
 * (`markdown-view`) leaves out: tables, images, task lists, raw HTML. Load it lazily. It takes
 * its content and extensions at mount: give it a `key` that changes with them.
 */
export default function TextEditorReadOnlyMarkdown({
  markdown,
  extraExtensions,
}: {
  markdown: string;
  extraExtensions?: Extensions;
}) {
  const editor = useTextEditor({
    content: markdown,
    format: "markdown",
    editable: false,
    extraExtensions,
    // A URL is a link, and a rendered link opens (new tab).
    links: { linkify: true, openOnClick: true },
  });
  return <TextEditorSheet editor={editor} variant="inline" slashMenu={false} />;
}
