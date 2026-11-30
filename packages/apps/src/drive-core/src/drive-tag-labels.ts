import { driveLabels } from "@/drive-core/src/drive-labels";
import type { TagEditDialogLabels } from "@/tag/src/tag-edit-dialog";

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

/** Wording of the bulk tag dialog: how many items it changes and how many it leaves out. */
export function driveBulkTagDialogLabels(count: number, skipped: number): TagEditDialogLabels {
  return {
    ...driveTagDialogLabels,
    title: driveLabels.tagsBulkTitle(count),
    description: driveLabels.tagsBulkDescription(skipped),
  };
}
