import { useCallback, useEffect, useMemo, useState } from "react";
import type { DriveFile } from "@/lib/files/drive-models";
import type { RowTagEditor } from "@/drive-core/src/drive-row-tags";
import type { TagDelta } from "@/lib/tags/tag-delta";
import { bulkTagSelection } from "@/lib/tags/bulk-tag-selection";

type UseTagDialogArgs = {
  /** Finds a row by id: the dialog reads its items' tags from here, so chips follow each write. */
  fileById: (id: string) => DriveFile | null | undefined;
  canEdit: (file: DriveFile) => boolean;
  change: (rows: readonly DriveFile[], delta: TagDelta) => Promise<void>;
  /** Every tag in use, for autocomplete. */
  suggestions: readonly string[];
  /** Called when a request to open finds nothing the person may tag (say so, do not stay silent). */
  onNothingWritable?: () => void;
};

/**
 * The tags dialog of Drive, Docs and Sheets (#2402): one item (from its row menu) or a
 * selection (from the selection bar), the same dialog either way. Opens over the ids it is
 * given and closes when none of them can be tagged any more.
 */
export function useTagDialog({
  fileById,
  canEdit,
  change,
  suggestions,
  onNothingWritable,
}: UseTagDialogArgs) {
  const [ids, setIds] = useState<readonly string[] | null>(null);
  const selection = useMemo(
    () =>
      bulkTagSelection(
        (ids ?? []).flatMap((id) => fileById(id) ?? []),
        canEdit,
      ),
    [canEdit, fileById, ids],
  );
  const hasWritable = selection.writable.length > 0;
  // A selection with nothing to tag does not open, and the dialog drops when it stops showing.
  useEffect(() => {
    if (ids !== null && !hasWritable) setIds(null);
  }, [hasWritable, ids]);

  const openFor = useCallback(
    (next: readonly string[]) => {
      const rows = next.flatMap((id) => fileById(id) ?? []);
      if (bulkTagSelection(rows, canEdit).writable.length === 0) {
        setIds(null);
        onNothingWritable?.();
        return;
      }
      setIds(next);
    },
    [canEdit, fileById, onNothingWritable],
  );
  const dialog = {
    open: ids !== null && hasWritable,
    count: selection.writable.length,
    skipped: selection.skipped,
    tags: selection.tags,
    suggestions,
    onAdd: (tag: string) => change(selection.writable, { tagsAdd: [tag] }),
    onRemove: (tag: string) => change(selection.writable, { tagsRemove: [tag] }),
    onClose: () => setIds(null),
  };
  /** Editing in a list row's Tags cell: the same rights, writes and suggestions as the dialog. */
  const rowEditor = useMemo<RowTagEditor>(
    () => ({
      canEdit,
      onAdd: (file, tag) => change([file], { tagsAdd: [tag] }),
      onRemove: (file, tag) => change([file], { tagsRemove: [tag] }),
      suggestions,
    }),
    [canEdit, change, suggestions],
  );
  return { openFor, dialog, rowEditor };
}
