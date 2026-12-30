import { useCallback, useMemo } from "react";
import { Tag as TagIcon } from "lucide-react";
import { useAppToast } from "@/hooks/use-app-toast";
import type { QueueMutation } from "@/hooks/use-queued-mutation";
import type { DriveFileMenuAction } from "@/drive-core/src/drive-file-actions";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { mayWriteTags } from "@/drive-core/src/use-drive-tags";
import { useTagChanges } from "@/drive-core/src/use-tag-changes";
import { useTagDialog } from "@/drive-core/src/use-tag-dialog";
import { normalizeApiVirtualPath } from "@/lib/files/drive-path-utils";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { useFileTreeTags } from "@/lib/files/tree-view/use-file-tree-tags";
import type { FileTreeEntryFilter } from "@/lib/files/tree-view/tree-view-predicates";

type UseDocsTagEditorArgs = {
  operations?: DriveAPIOperations;
  /** The rows on screen: the dialog reads its items' tags from here, so chips follow each write. */
  files: readonly DriveFile[];
  inTrash: boolean;
  /** The Docs undo queue: tag edits go through it, so each has a toast with Undo (and Cmd+Z). */
  queueMutation?: QueueMutation;
  /** For the tags offered while typing: the signed-in user and what Docs lists. */
  username: string;
  entryFilter?: FileTreeEntryFilter;
  /** Tags shown at once while the list re-reads (see {@link useTagOverrides}). */
  overrides?: {
    set: (entries: ReadonlyMap<string, readonly string[]>) => void;
    clear: (ids: readonly string[]) => void;
  };
};

const pathOf = (row: DriveFile) => normalizeApiVirtualPath(row.apiPath ?? "");

/**
 * Tags in Docs and Sheets (#2402): a "Tags" action in the row menu and in the selection bar.
 * The change, undo and dialog logic is shared with Drive ({@link useTagChanges},
 * {@link useTagDialog}); this adds how Docs lists rows and shows new tags (overrides over its
 * tree-read rows).
 */
export function useDocsTagEditor({
  operations,
  files,
  inTrash,
  queueMutation,
  username,
  entryFilter,
  overrides,
}: UseDocsTagEditorArgs) {
  const { showError } = useAppToast();
  const setTags = operations?.setTags;

  const canEdit = useCallback(
    (file: DriveFile) =>
      Boolean(setTags) &&
      !inTrash &&
      Boolean(file.apiPath?.trim()) &&
      mayWriteTags(file.mayManageStructure, file.mayEditContent),
    [inTrash, setTags],
  );

  // New tags show over the rows at once; taking them back sets the old tags until the list catches up.
  const setOverrides = overrides?.set;
  const show = useCallback(
    (tagsById: ReadonlyMap<string, readonly string[]>) => {
      const before = new Map(
        files.filter((row) => tagsById.has(row.id)).map((row) => [row.id, row.tags]),
      );
      setOverrides?.(tagsById);
      return () => setOverrides?.(before);
    },
    [files, setOverrides],
  );
  const change = useTagChanges({
    setTags,
    setTagsBulk: operations?.setTagsBulk,
    queueMutation,
    pathOf,
    show,
    showError,
  });

  const filesById = useMemo(() => new Map(files.map((row) => [row.id, row])), [files]);
  const fileById = useCallback((id: string) => filesById.get(id), [filesById]);
  // Every tag in use on Docs files, for autocomplete (the same list as the sidebar).
  const suggestions = useFileTreeTags(username, entryFilter);
  // Stable, so the row tag editor and the menu actions keep their identity (#3270).
  const onNothingWritable = useCallback(() => showError(driveLabels.tagsNoneWritable), [showError]);
  const { openFor, dialog, rowEditor } = useTagDialog({
    fileById,
    canEdit,
    change,
    suggestions,
    onNothingWritable,
  });

  const actionsFor = useCallback(
    (file: DriveFile): DriveFileMenuAction[] =>
      canEdit(file)
        ? [
            {
              id: "tags",
              label: driveLabels.detailTags,
              icon: <TagIcon />,
              onClick: () => openFor([file.id]),
            },
          ]
        : [],
    [canEdit, openFor],
  );

  return {
    /** The selection bar offers Tag only where tags can be written. */
    bulkEnabled: Boolean(setTags) && !inTrash,
    openBulk: openFor,
    actionsFor,
    /** Editing in a list row's Tags cell. */
    rowEditor,
    /** One dialog for an item or a selection (count 1 reads as the plain dialog). */
    dialog,
  };
}
