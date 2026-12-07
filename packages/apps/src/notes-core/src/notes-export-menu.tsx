import { FileCode, Printer, SquareArrowOutUpRight } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { useAppToast } from "@/hooks/use-app-toast";
import { defaultNotesLabels } from "@/notes-core/src/notes-labels";
import { downloadNoteAsMarkdown } from "@/notes-core/src/notes-markdown-export";
import {
  cancelPreparedTextEditorPrint,
  prepareTextEditorPrint,
  printTextEditorSheet,
} from "@/text-editor-core/src/text-editor-print";
import type { Editor } from "@tiptap/core";

/** A note's editor has no sheet padding of its own, so the paper margin is set here. */
const NOTE_PRINT_PAGE_MARGIN = "0.75in";

/**
 * Print and Markdown download for the open note. No Invite (Notes shares per notebook)
 * and no Word: a note is plain Markdown.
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
      toast.showError(defaultNotesLabels.toolbarDownloadFailed);
    }
  };
  const printOptions = { title, pageMargin: NOTE_PRINT_PAGE_MARGIN };
  const items: DropdownMenuEntry[] = [
    {
      id: "download-markdown",
      label: defaultNotesLabels.selectionDownloadMarkdown,
      icon: <FileCode className="size-4" />,
      onClick: downloadMarkdown,
    },
    { type: "separator", id: "group-1" },
    {
      id: "print",
      label: defaultNotesLabels.toolbarPrint,
      icon: <Printer className="size-4" />,
      onClick: () => printTextEditorSheet(editor, printOptions),
    },
  ];
  return (
    <DropdownMenu
      align="end"
      sideOffset={10}
      disabled={!editor}
      items={items}
      // Build the print frame while the menu is open, so Print can run inside the tap (iOS).
      onOpenChange={(open) =>
        open ? prepareTextEditorPrint(editor, printOptions) : cancelPreparedTextEditorPrint()
      }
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
