import { FileCode } from "lucide-react";
import type { Note } from "@/lib/models/note";
import type { NotesUILabels } from "./notes-labels";
import { downloadNotesAsMarkdown } from "./notes-markdown-export";

/** The multi-select bar's Markdown download: nothing while no note is selected. */
export function selectionMarkdownAction(
  labels: Pick<NotesUILabels, "selectionDownloadMarkdown" | "toolbarDownloadFailed">,
  selected: readonly Note[],
  showError: (message: string) => void,
) {
  if (selected.length === 0) return [];
  return [
    {
      label: labels.selectionDownloadMarkdown,
      icon: <FileCode className="size-4" />,
      onClick: () =>
        void downloadNotesAsMarkdown(selected).catch(() => showError(labels.toolbarDownloadFailed)),
    },
  ];
}
