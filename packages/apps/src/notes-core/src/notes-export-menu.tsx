import { Download } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { menuItemEntries } from "@/docs-core/src/docs-header-actions";
import { docsShareMenuItems } from "@/docs-core/src/docs-share-menu-action";
import { useDocsDownload } from "@/docs-core/src/use-docs-download";
import { printTextEditorSheet } from "@/text-editor-core/src/text-editor-print";
import type { Editor } from "@tiptap/core";

/**
 * Print and Markdown download for the open note: the Docs Share menu without Invite,
 * because Notes shares per notebook. Word stays out: a note is plain Markdown.
 */
export function NotesExportMenu({
  editor,
  title,
  label,
}: {
  /** The note's bound editor; null until it is ready, which disables the menu. */
  editor: Editor | null;
  title: string;
  label: string;
}) {
  const download = useDocsDownload(editor, title.trim() || "Untitled note", "markdown");
  const items = docsShareMenuItems({
    labels: docsLabels,
    download: {
      busy: download.busy,
      downloadMarkdown: download.downloadMarkdown,
      downloadWord: download.downloadWord,
    },
    onPrint: () => printTextEditorSheet(editor),
    contentUnavailable: !editor,
  }).filter((item) => item.type === "separator" || item.id !== "download-word");
  return (
    <DropdownMenu
      align="end"
      sideOffset={10}
      disabled={!editor}
      items={menuItemEntries(items)}
      contentClassName="min-w-[11rem] p-1.5"
      trigger={
        <IconButton
          label={label}
          icon={<Download />}
          size="md"
          variant="ghost"
          disabled={!editor}
        />
      }
    />
  );
}
