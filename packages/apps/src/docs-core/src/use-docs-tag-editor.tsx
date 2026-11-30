import { useCallback, useMemo, useState } from "react";
import { Tag as TagIcon } from "lucide-react";
import { useAppToast } from "@/hooks/use-app-toast";
import type { DriveFileMenuAction } from "@/drive-core/src/drive-file-actions";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { mayWriteTags } from "@/drive-core/src/use-drive-tags";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { normalizeApiVirtualPath } from "@/lib/files/drive-path-utils";

type UseDocsTagEditorArgs = {
  operations?: DriveAPIOperations;
  /** The rows on screen: the dialog reads its item's tags from here, so chips follow each write. */
  files: readonly DriveFile[];
  inTrash: boolean;
};

/**
 * Docs has no details panel, so tags are edited from a "Tags" action in the row menu
 * (#2402). The write goes through Drive's operations (online or queued offline); the list
 * re-reads the file tree, so the chips in the row and the dialog follow.
 */
export function useDocsTagEditor({ operations, files, inTrash }: UseDocsTagEditorArgs) {
  const { showError } = useAppToast();
  const [openId, setOpenId] = useState<string | null>(null);
  const setTags = operations?.setTags;

  const canEdit = useCallback(
    (file: DriveFile) =>
      Boolean(setTags) &&
      !inTrash &&
      Boolean(file.apiPath?.trim()) &&
      mayWriteTags(file.mayManageStructure, file.mayEditContent),
    [inTrash, setTags],
  );

  const actionsFor = useCallback(
    (file: DriveFile): DriveFileMenuAction[] =>
      canEdit(file)
        ? [
            {
              id: "tags",
              label: driveLabels.detailTags,
              icon: <TagIcon />,
              onClick: () => setOpenId(file.id),
            },
          ]
        : [],
    [canEdit],
  );

  const file = openId ? (files.find((row) => row.id === openId) ?? null) : null;

  const write = useCallback(
    (delta: { tagsAdd?: string[]; tagsRemove?: string[] }) => {
      if (!file?.apiPath || !setTags) return;
      void setTags({ path: normalizeApiVirtualPath(file.apiPath), ...delta }).catch(
        (error: unknown) => showError(error instanceof Error ? error.message : String(error)),
      );
    },
    [file, setTags, showError],
  );

  const suggestions = useMemo(
    () => [...new Set(files.flatMap((row) => row.tags))].sort((a, b) => a.localeCompare(b)),
    [files],
  );

  return {
    actionsFor,
    dialog: {
      open: file !== null,
      tags: file?.tags ?? [],
      suggestions,
      onAdd: (tag: string) => write({ tagsAdd: [tag] }),
      onRemove: (tag: string) => write({ tagsRemove: [tag] }),
      onClose: () => setOpenId(null),
    },
  };
}
