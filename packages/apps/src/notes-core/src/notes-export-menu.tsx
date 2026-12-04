import { SquareArrowOutUpRight } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { menuItemEntries } from "@/docs-core/src/docs-header-actions";
import { docsShareMenuItems } from "@/docs-core/src/docs-share-menu-action";
import { useAppToast } from "@/hooks/use-app-toast";
import { downloadNoteAsMarkdown } from "@/notes-core/src/notes-markdown-export";
import { printTextEditorSheet } from "@/text-editor-core/src/text-editor-print";
import type { Editor } from "@tiptap/core";

/** A note's editor has no sheet padding of its own, so the paper margin is set here. */
const NOTE_PRINT_PAGE_MARGIN = "0.75in";

/**
 * Print and Markdown download for the open note: the Docs Share menu without Invite,
 * because Notes shares per notebook. Word stays out: a note is plain Markdown.
 */
export function NotesExportMenu({
  editor,
  title,
  tags,
  label,
}: {
  /** The note's bound editor; null until it is ready, which disables the menu. */
  editor: Editor | null;
  title: string;
  tags: readonly string[];
  label: string;
}) {
  const toast = useAppToast();
  const downloadMarkdown = () => {
    if (!editor) return;
    try {
      downloadNoteAsMarkdown(editor, title, tags);
    } catch {
      toast.showError(docsLabels.downloadFailed);
    }
  };
  const items = docsShareMenuItems({
    labels: docsLabels,
    download: { busy: false, downloadMarkdown, downloadWord: () => {} },
    onPrint: () => printTextEditorSheet(editor, { title, pageMargin: NOTE_PRINT_PAGE_MARGIN }),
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
          icon={<SquareArrowOutUpRight />}
          size="md"
          variant="ghost"
          disabled={!editor}
        />
      }
    />
  );
}
