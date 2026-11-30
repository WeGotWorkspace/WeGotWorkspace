import { useCallback, useMemo, useState } from "react";
import { Tag as TagIcon } from "lucide-react";
import { useAppToast } from "@/hooks/use-app-toast";
import type { DriveFileMenuAction } from "@/drive-core/src/drive-file-actions";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { mayWriteTags } from "@/drive-core/src/use-drive-tags";
import { tagsAfterDelta } from "@/lib/tags/tag-delta";
import { useFileTreeTags } from "@/lib/files/tree-view/use-file-tree-tags";
import type { FileTreeEntryFilter } from "@/lib/files/tree-view/tree-view-predicates";
import { bulkTagSelection } from "@/lib/tags/bulk-tag-selection";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { normalizeApiVirtualPath } from "@/lib/files/drive-path-utils";

type UseDocsTagEditorArgs = {
  operations?: DriveAPIOperations;
  /** The rows on screen: the dialog reads its item's tags from here, so chips follow each write. */
  files: readonly DriveFile[];
  inTrash: boolean;
  /** For the tags offered while typing: the signed-in user and what Docs lists. */
  username: string;
  entryFilter?: FileTreeEntryFilter;
  /** Tags shown at once while the list re-reads (see {@link useTagOverrides}). */
  overrides?: {
    set: (entries: ReadonlyMap<string, readonly string[]>) => void;
    clear: (ids: readonly string[]) => void;
  };
};

/**
 * Docs has no details panel, so tags are edited from a "Tags" action in the row menu
 * (#2402). The write goes through Drive's operations (online or queued offline); the list
 * re-reads the file tree, so the chips in the row and the dialog follow.
 */
export function useDocsTagEditor({
  operations,
  files,
  inTrash,
  username,
  entryFilter,
  overrides,
}: UseDocsTagEditorArgs) {
  const { showError } = useAppToast();
  const [openId, setOpenId] = useState<string | null>(null);
  const setTags = operations?.setTags;
  const setTagsBulk = operations?.setTagsBulk;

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
    async (delta: { tagsAdd?: string[]; tagsRemove?: string[] }) => {
      if (!file?.apiPath || !setTags) return;
      const id = file.id;
      overrides?.set(new Map([[id, tagsAfterDelta(file.tags, delta)]]));
      try {
        await setTags({ path: normalizeApiVirtualPath(file.apiPath), ...delta });
      } catch (error) {
        overrides?.clear([id]);
        showError(error instanceof Error ? error.message : String(error));
        // The dialog's Unsaved tag shows it too.
        throw error;
      }
    },
    [file, overrides, setTags, showError],
  );

  // Bulk (#2402): the selection bar's Tag action. Each edit is written to every item the
  // person may tag, one after the other; a failure is shown and the rest still go out.
  const [bulkIds, setBulkIds] = useState<readonly string[] | null>(null);
  const bulk = useMemo(
    () =>
      bulkTagSelection(
        (bulkIds ?? []).flatMap((id) => files.find((row) => row.id === id) ?? []),
        canEdit,
      ),
    [bulkIds, canEdit, files],
  );
  const writeBulk = useCallback(
    async (delta: { tagsAdd?: string[]; tagsRemove?: string[] }) => {
      if (!setTags) return;
      const targets = bulk.writable.filter((row) => row.apiPath);
      // The chips follow the click; a failed write takes its items' override back.
      overrides?.set(new Map(targets.map((row) => [row.id, tagsAfterDelta(row.tags, delta)])));
      const failed = (ids: readonly string[], error: unknown) => {
        overrides?.clear(ids);
        showError(error instanceof Error ? error.message : String(error));
      };
      if (setTagsBulk && targets.length > 1) {
        // One request for the whole selection, not one per item.
        try {
          await setTagsBulk({
            items: targets.map((row) => ({
              path: normalizeApiVirtualPath(row.apiPath ?? ""),
              nodeId: row.nodeId,
            })),
            ...delta,
          });
        } catch (error) {
          failed(
            targets.map((row) => row.id),
            error,
          );
          throw error;
        }
        return;
      }
      for (const row of targets) {
        try {
          await setTags({ path: normalizeApiVirtualPath(row.apiPath ?? ""), ...delta });
        } catch (error) {
          failed([row.id], error);
          throw error;
        }
      }
    },
    [bulk.writable, overrides, setTags, setTagsBulk, showError],
  );

  // Every tag in use on Docs files, for autocomplete (the same list as the sidebar).
  const suggestions = useFileTreeTags(username, entryFilter);

  const bulkDialog = {
    open: bulkIds !== null && bulk.writable.length > 0,
    count: bulk.writable.length,
    skipped: bulk.skipped,
    tags: bulk.tags,
    suggestions,
    onAdd: (tag: string) => writeBulk({ tagsAdd: [tag] }),
    onRemove: (tag: string) => writeBulk({ tagsRemove: [tag] }),
    onClose: () => setBulkIds(null),
  };

  return {
    /** The selection bar offers Tag only where tags can be written. */
    bulkEnabled: Boolean(setTags) && !inTrash,
    openBulk: (ids: readonly string[]) => setBulkIds(ids),
    bulkDialog,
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
