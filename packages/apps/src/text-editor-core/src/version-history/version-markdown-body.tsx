import { useMemo } from "react";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";
import { VersionDiffDecorations } from "@/text-editor-core/src/version-history/version-diff-decorations";
import { MAX_VIEW_DIFF_CHARS, type VersionBodyProps } from "@/version-history/version-view-bodies";

/**
 * A Docs version: the editor's own read-only Markdown body, with the word diff as
 * decorations. Keyed by the caller on both texts, so a new comparison is a new editor.
 */
export function VersionMarkdownBody({ newer, older }: VersionBodyProps) {
  const extensions = useMemo(
    () => [
      VersionDiffDecorations.configure({
        older: older !== null && newer.length + older.length <= MAX_VIEW_DIFF_CHARS ? older : null,
      }),
    ],
    [newer, older],
  );
  const editor = useTextEditor({
    content: newer,
    format: "markdown",
    editable: false,
    extraExtensions: extensions,
    links: { linkify: true, openOnClick: true },
  });
  return <TextEditorSheet editor={editor} variant="sheet" fill slashMenu={false} />;
}
