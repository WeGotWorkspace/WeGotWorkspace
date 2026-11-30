import { useCallback, useEffect, useMemo, useState } from "react";
import { Tag as TagIcon } from "lucide-react";
import { resolveDriveFileApiPath } from "@/drive-core/src/drive-batch-utils";
import { patchAllFilesRows } from "@/drive-core/src/drive-view-rows";
import type { DriveListState } from "@/drive-core/src/use-drive-list";
import type { DriveShellState } from "@/drive-core/src/use-drive-shell";
import { driveLabels } from "@/drive-core/src/drive-labels";
import type { DriveFile } from "@/lib/files/drive-models";
import { TagBatchPartialError } from "@/lib/tags/tag-batch-error";
import { hasTagDelta, invertTagDelta, tagsAfterDelta, type TagDelta } from "@/lib/tags/tag-delta";
import { useFileTreeTags } from "@/lib/files/tree-view/use-file-tree-tags";
import { bulkTagSelection } from "@/lib/tags/bulk-tag-selection";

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
 * Tags on Drive and Docs rows (#2402). One write path for one file or a selection:
 * a delta per row, undoable, sent as it is made. Offered only where the operations
 * can set tags (signed-in accounts; not guests).
 */
export function useDriveTags({ shell, list }: { shell: DriveShellState; list: DriveListState }) {
  const { setFiles, view, operations, currentUsername, groupRootNames, inTrashView } = shell;
  const { fileById, queueMutation } = list;
  const setTags = operations?.setTags;
  const setTagsBulk = operations?.setTagsBulk;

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

  const changeTags = useCallback(
    (ids: readonly string[], delta: TagDelta): Promise<void> => {
      if (!setTags) return Promise.resolve();
      const rows = ids
        .map((id) => fileById(id))
        .filter((file): file is DriveFile => canEditTags(file));
      if (rows.length === 0) return Promise.resolve();
      const writable = new Set(rows.map((row) => row.id));
      const before = new Map(rows.map((row) => [row.id, row.tags]));
      const apply = (items: DriveFile[]) =>
        items.map((item) =>
          writable.has(item.id) ? { ...item, tags: tagsAfterDelta(item.tags, delta) } : item,
        );
      const restore = (items: DriveFile[]) =>
        items.map((item) =>
          writable.has(item.id) ? { ...item, tags: before.get(item.id) ?? [] } : item,
        );
      setFiles(apply);
      const restoreFlat = patchAllFilesRows(view, shell.patchAllFiles, apply);
      const writes = rows.map((row) => {
        const path = resolveDriveFileApiPath(row, currentUsername, groupRootNames);
        const after = tagsAfterDelta(row.tags, delta);
        return { path, nodeId: row.nodeId, delta, undoDelta: invertTagDelta(row.tags, after) };
      });
      const run = async (signal: AbortSignal, markCompleted: (key: string) => void) => {
        if (setTagsBulk && writes.length > 1) {
          // One request for the whole selection, not one per item.
          try {
            await setTagsBulk(
              { items: writes.map(({ path, nodeId }) => ({ path, nodeId })), ...delta },
              { signal },
            );
          } catch (error) {
            // A partly rejected batch: the items that landed are marked, so Undo takes them back.
            if (error instanceof TagBatchPartialError) {
              for (const path of error.applied.keys()) markCompleted(path);
            }
            throw error;
          }
          for (const write of writes) markCompleted(write.path);
          return;
        }
        for (const write of writes) {
          await setTags({ path: write.path, ...write.delta }, { signal });
          markCompleted(write.path);
        }
      };
      // Settles when the write has run, so a dialog can show Saving and Saved.
      let settle: { ok: () => void; fail: (error: unknown) => void } = { ok() {}, fail() {} };
      const settled = new Promise<void>((ok, fail) => {
        settle = { ok, fail };
      });
      settled.catch(() => undefined);
      queueMutation({
        key: `drive:tags:${[...writable].join(",")}`,
        toastMessage: rows.length === 1 ? "Tags updated" : `Tags updated on ${rows.length} items`,
        icon: <TagIcon className="size-4" />,
        execute: async (signal, markCompleted) => {
          try {
            await run(signal, markCompleted);
            settle.ok();
          } catch (error) {
            settle.fail(error);
            throw error;
          }
        },
        // Only the items the server applied are taken back, each by its own delta; items with
        // the same delta go back in one request.
        revert: async (completed) => {
          const groups = new Map<string, { delta: TagDelta; items: typeof writes }>();
          for (const write of writes) {
            if (completed !== null && !completed.has(write.path)) continue;
            if (!hasTagDelta(write.undoDelta)) continue;
            const key = JSON.stringify(write.undoDelta);
            const group = groups.get(key) ?? { delta: write.undoDelta, items: [] };
            group.items.push(write);
            groups.set(key, group);
          }
          for (const { delta: undoDelta, items } of groups.values()) {
            if (setTagsBulk && items.length > 1) {
              await setTagsBulk({
                items: items.map(({ path, nodeId }) => ({ path, nodeId })),
                ...undoDelta,
              });
            } else {
              for (const write of items) await setTags({ path: write.path, ...undoDelta });
            }
          }
        },
        undo: () => {
          setFiles(restore);
          restoreFlat();
        },
        undoToastMessage: "Tag change undone.",
      });
      return settled;
    },
    [
      canEditTags,
      currentUsername,
      fileById,
      groupRootNames,
      queueMutation,
      setFiles,
      setTags,
      setTagsBulk,
      shell.patchAllFiles,
      view,
    ],
  );

  /** Every tag in use on the device's file tree, for autocomplete (the same list as the sidebar). */
  const tagSuggestions = useFileTreeTags(currentUsername);

  // Bulk tagging (#2402): the selection bar's Tag action opens a dialog over the selection.
  const { selectedIds } = list;
  const [bulkOpen, setBulkOpen] = useState(false);
  // One item opened from its row menu (Tags), instead of the selection.
  const [soloId, setSoloId] = useState<string | null>(null);
  const targetIds = useMemo(() => (soloId ? [soloId] : selectedIds), [selectedIds, soloId]);
  const bulk = useMemo(
    () =>
      bulkTagSelection(
        targetIds.flatMap((id) => fileById(id) ?? []),
        (file) => canEditTags(file),
      ),
    [canEditTags, fileById, targetIds],
  );
  const bulkIds = useMemo(() => bulk.writable.map((file) => file.id), [bulk.writable]);
  const hasWritable = bulk.writable.length > 0;
  // The flag follows the click: nothing to tag means no open, and it drops when the
  // dialog stops being shown, so a later selection does not open it unasked.
  const openBulk = useCallback(() => {
    setSoloId(null);
    setBulkOpen(hasWritable);
  }, [hasWritable]);
  /** The Tags action of a row menu: the dialog over that one item. */
  const openFor = useCallback((id: string) => {
    setSoloId(id);
    setBulkOpen(true);
  }, []);
  /** Row menu entries: Tags, where the person may tag the item. */
  const actionsFor = useCallback(
    (file: DriveFile) =>
      canEditTags(file)
        ? [
            {
              id: "tags",
              label: driveLabels.detailTags,
              icon: <TagIcon className="size-4" />,
              onClick: () => openFor(file.id),
            },
          ]
        : [],
    [canEditTags, openFor],
  );
  useEffect(() => {
    if (!hasWritable) setBulkOpen(false);
  }, [hasWritable]);
  const bulkDialog = {
    open: bulkOpen && hasWritable,
    count: bulk.writable.length,
    skipped: bulk.skipped,
    tags: bulk.tags,
    suggestions: tagSuggestions,
    onAdd: (tag: string) => changeTags(bulkIds, { tagsAdd: [tag] }),
    onRemove: (tag: string) => changeTags(bulkIds, { tagsRemove: [tag] }),
    onClose: () => {
      setBulkOpen(false);
      setSoloId(null);
    },
  };

  return { canEditTags, changeTags, tagSuggestions, openBulk, actionsFor, bulkDialog };
}
