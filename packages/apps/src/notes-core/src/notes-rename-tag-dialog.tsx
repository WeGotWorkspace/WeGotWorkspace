import type { ReactElement } from "react";
import { TagRenameDialog, type TagRenameDialogProps } from "@/tag/src/tag-rename-dialog";

export type NotesRenameTagDialogProps = Omit<TagRenameDialogProps, "surfaceClassName">;

/** The shared tag rename dialog on the Notes dialog surface. */
export function NotesRenameTagDialog(props: NotesRenameTagDialogProps): ReactElement {
  return <TagRenameDialog {...props} surfaceClassName="notes-dialog-surface" />;
}
