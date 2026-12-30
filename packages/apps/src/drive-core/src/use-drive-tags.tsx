import { useCallback } from "react";
import { useStableHandler } from "@/lib/use-stable-items";
import { Tag as TagIcon } from "lucide-react";
import { resolveDriveFileApiPath } from "@/drive-core/src/drive-batch-utils";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { patchAllFilesRows } from "@/drive-core/src/drive-view-rows";
import type { DriveListState } from "@/drive-core/src/use-drive-list";
import type { DriveShellState } from "@/drive-core/src/use-drive-shell";
import { useTagChanges } from "@/drive-core/src/use-tag-changes";
import { useTagDialog } from "@/drive-core/src/use-tag-dialog";
import { useAppToast } from "@/hooks/use-app-toast";
import type { DriveFile } from "@/lib/files/drive-models";
import { useFileTreeTags } from "@/lib/files/tree-view/use-file-tree-tags";
import type { TagDelta } from "@/lib/tags/tag-delta";

/**
 * Whether the rights an item reports allow a tag write: structure or edit rights, or rights
 * not named at all (the server decides then).
 */
export function mayWriteTags(
  mayManageStructure: boolean | undefined,
  mayEditContent: boolean | undefined,
): boolean {
  return (
    mayManageStructure === true ||
    mayEditContent === true ||
    (mayManageStructure === undefined && mayEditContent === undefined)
  );
}

/**
 * Tags in Drive (#2402): the Details panel, the row menu, the selection bar. The change,
 * undo and dialog logic is shared with Docs and Sheets ({@link useTagChanges},
 * {@link useTagDialog}); this adds how Drive finds a row and shows tags in its list state.
 */
export function useDriveTags({ shell, list }: { shell: DriveShellState; list: DriveListState }) {
  const { showError } = useAppToast();
  const { setFiles, view, operations, currentUsername, groupRootNames, inTrashView } = shell;
  const { fileById, queueMutation, selectedIds } = list;
  // Someone from outside tags nothing (Epic #2840): no editor, row action or selection Tag.
  const setTags = shell.sharedOnly ? undefined : operations?.setTags;

  /**
   * Tags are metadata: whoever may write the item may tag it (structure or edit rights,
   * as the server checks). Rights the listing did not name leave the editor on; the server
   * refuses a write that is not allowed.
   */
  const canEditTags = useCallback(
    (file: DriveFile | null | undefined, fetchedMayManageStructure?: boolean): boolean => {
      if (!setTags || inTrashView || file == null || !file.apiPath?.trim()) return false;
      return mayWriteTags(
        file.mayManageStructure ?? fetchedMayManageStructure,
        file.mayEditContent,
      );
    },
    [inTrashView, setTags],
  );

  const pathOf = useCallback(
    (row: DriveFile) => resolveDriveFileApiPath(row, currentUsername, groupRootNames),
    [currentUsername, groupRootNames],
  );
  // The list state shows new tags at once; the returned function takes them back.
  const show = useCallback(
    (tagsById: ReadonlyMap<string, readonly string[]>) => {
      const before = new Map<string, readonly string[]>();
      const apply = (items: DriveFile[]) =>
        items.map((item) => {
          const tags = tagsById.get(item.id);
          if (!tags) return item;
          before.set(item.id, item.tags);
          return { ...item, tags: [...tags] };
        });
      setFiles(apply);
      const restoreFlat = patchAllFilesRows(view, shell.patchAllFiles, apply);
      return () => {
        setFiles((items) =>
          items.map((item) =>
            before.has(item.id) ? { ...item, tags: [...(before.get(item.id) ?? [])] } : item,
          ),
        );
        restoreFlat();
      };
    },
    [setFiles, shell.patchAllFiles, view],
  );
  const change = useTagChanges({
    setTags,
    setTagsBulk: shell.sharedOnly ? undefined : operations?.setTagsBulk,
    queueMutation,
    pathOf,
    show,
    showError,
  });

  /** For the Details panel: tags on one item by ids. */
  const changeTags = useCallback(
    (ids: readonly string[], delta: TagDelta) =>
      change(
        ids.flatMap((id) => fileById(id) ?? []).filter((file) => canEditTags(file)),
        delta,
      ),
    [canEditTags, change, fileById],
  );

  // Every tag in use on the device's file tree, for autocomplete (the same list as the sidebar).
  const tagSuggestions = useFileTreeTags(currentUsername);
  const onNothingWritable = useCallback(() => showError(driveLabels.tagsNoneWritable), [showError]);
  const { openFor, dialog, rowEditor } = useTagDialog({
    fileById,
    canEdit: canEditTags,
    change,
    suggestions: tagSuggestions,
    onNothingWritable,
  });
  /** The selection bar's Tag action: the dialog over the selection. */
  const openBulk = useCallback(() => openFor(selectedIds), [openFor, selectedIds]);
  // Called from a row menu click: one identity keeps the memoised list rows (#3270).
  const openForRow = useStableHandler(openFor);
  /** Row menu entries: Tags, where the person may tag the item. */
  const actionsFor = useCallback(
    (file: DriveFile) =>
      canEditTags(file)
        ? [
            {
              id: "tags",
              label: driveLabels.detailTags,
              icon: <TagIcon className="size-4" />,
              onClick: () => openForRow([file.id]),
            },
          ]
        : [],
    [canEditTags, openForRow],
  );

  return {
    canEditTags,
    changeTags,
    tagSuggestions,
    openBulk,
    actionsFor,
    rowEditor,
    bulkDialog: dialog,
  };
}
