import { driveLabels } from "@/drive-core/src/drive-labels";
import type { TagEditDialogLabels } from "@/tag/src/tag-edit-dialog";
import type { DriveRowTagsLabels } from "@/drive-core/src/drive-row-tags";

/** Wording of the tag dialog for one item (Docs row menu). */
export const driveTagDialogLabels: TagEditDialogLabels = {
  title: driveLabels.detailTags,
  description: driveLabels.tagsDialogDescription,
  done: driveLabels.tagsDialogDone,
  add: driveLabels.tagAdd,
  addAria: driveLabels.tagAddAria,
  removeAria: driveLabels.tagRemoveAria,
  rejectHint: driveLabels.tagRejectHint,
};

/** Wording of the Tags cell in a list row. */
export const driveRowTagsLabels: DriveRowTagsLabels = {
  showAll: driveLabels.tagsShowAll,
  edit: driveLabels.tagsEditRow,
  add: driveLabels.tagAdd,
  addAria: driveLabels.tagAddAria,
  removeAria: driveLabels.tagRemoveAria,
  rejectHint: driveLabels.tagRejectHint,
};

/** Wording of the bulk tag dialog: how many items it changes and how many it leaves out. */
export function driveBulkTagDialogLabels(count: number, skipped: number): TagEditDialogLabels {
  // One item (from its row menu): the plain dialog.
  if (count === 1 && skipped === 0) return driveTagDialogLabels;
  return {
    ...driveTagDialogLabels,
    title: driveLabels.tagsBulkTitle(count),
    description: driveLabels.tagsBulkDescription(skipped),
  };
}
