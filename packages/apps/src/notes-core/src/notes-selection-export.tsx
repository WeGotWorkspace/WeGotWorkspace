import { FileCode } from "lucide-react";
import type { Note } from "@/lib/models/note";
import { downloadNotesAsMarkdown } from "./notes-markdown-export";

/** The multi-select bar's Markdown download: nothing while no note is selected. */
export function selectionMarkdownAction(label: string, selected: readonly Note[]) {
  if (selected.length === 0) return [];
  return [
    {
      label,
      icon: <FileCode className="size-4" />,
      onClick: () => void downloadNotesAsMarkdown(selected),
    },
  ];
}
