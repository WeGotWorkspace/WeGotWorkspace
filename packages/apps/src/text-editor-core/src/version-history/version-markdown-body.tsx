import { useEffect } from "react";
import type { TextEditorPageSetup } from "@/lib/page-format";
import { TextEditorFrame } from "@/text-editor-core/src/text-editor-frame";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";
import {
  textEditorPaginated,
  useTextEditorPageSetup,
} from "@/text-editor-core/src/use-text-editor-page-setup";
import {
  showVersionDiff,
  VersionDiffDecorations,
} from "@/text-editor-core/src/version-history/version-diff-decorations";
import { MAX_VIEW_DIFF_CHARS, type VersionBodyProps } from "@/version-history/version-view-bodies";

const noop = () => {};
const extensions = [VersionDiffDecorations];

/**
 * A Docs version: the editor's own read-only Markdown body in the editor's own frame and
 * paper (the document's page setup: size, margins, pages), with the word diff as
 * decorations. One editor for the whole view: another version swaps its text in place.
 */
export function VersionMarkdownBody({
  newer,
  older,
  toolbar,
  pageSetup,
}: VersionBodyProps & { pageSetup?: TextEditorPageSetup }) {
  const paginated = textEditorPaginated(pageSetup);
  const editor = useTextEditor({
    content: newer,
    format: "markdown",
    editable: false,
    extraExtensions: extensions,
    links: { linkify: true, openOnClick: true },
    pagination: pageSetup ? { setup: pageSetup, enabled: paginated } : undefined,
  });
  useTextEditorPageSetup(editor, pageSetup, paginated);
  // Another version or comparison: swap the text and marks in this editor, in one step.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const compare = older !== null && newer.length + older.length <= MAX_VIEW_DIFF_CHARS;
    showVersionDiff(editor, newer, compare ? older : null);
  }, [editor, newer, older]);
  return (
    <TextEditorFrame
      format="markdown"
      pageSetup={pageSetup}
      sheetFill
      viewSource={false}
      source={{ value: newer, onChange: noop, editable: false }}
      formatBar={toolbar ?? null}
      sheet={
        <TextEditorSheet
          editor={editor}
          variant="sheet"
          fill
          slashMenu={false}
          pageBreak={pageSetup != null}
          paginated={paginated}
          fitToScreen={pageSetup?.fitToScreen === true}
          className="min-h-0 flex-1"
        />
      }
    />
  );
}
