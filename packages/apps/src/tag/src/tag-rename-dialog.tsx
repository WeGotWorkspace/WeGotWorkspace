import { useId, useState, type ReactElement } from "react";
import { Button } from "@/button/src/button";
import { isValidNewTag, normalizeTag } from "@/lib/tags/tag-rules";
import { FieldLabelRow } from "@/ui/field-label-row";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";

export type TagRenameDialogLabels = {
  renameTagTitle: string;
  renameTagDescription: string;
  renameTagNameLabel: string;
  renameTagConfirm: string;
  dialogCancel: string;
  tagCharsetHint: string;
  /** Shown when the new name is already a tag: the two will merge. */
  renameTagMergeHint: (tag: string) => string;
};

export type TagRenameDialogProps = {
  open: boolean;
  tag: string;
  /** Existing tags, lowercased — used only for the merge hint. */
  existingTags: readonly string[];
  labels: TagRenameDialogLabels;
  /** The app's dialog surface class (`notes-dialog-surface`). */
  surfaceClassName?: string;
  onClose: () => void;
  onRename: (next: string) => void;
};

/**
 * Rename a tag everywhere in an app (Notes, Tasks): the new name follows the shared tag
 * rule, and a name already in use says the two tags merge. The app does the writes.
 */
export function TagRenameDialog({
  open,
  tag,
  existingTags,
  labels,
  surfaceClassName,
  onClose,
  onRename,
}: TagRenameDialogProps): ReactElement {
  const hintId = useId();
  const inputId = useId();
  // The draft starts over from the tag on each open.
  const session = open ? tag : null;
  const [draftSession, setDraftSession] = useState(session);
  const [draft, setDraft] = useState(tag);
  if (session !== draftSession) {
    setDraftSession(session);
    if (session !== null) setDraft(tag);
  }

  const normalizedDraft = normalizeTag(draft);
  const unchanged = normalizedDraft === normalizeTag(tag);
  const valid = isValidNewTag(draft);
  const merges =
    valid &&
    !unchanged &&
    existingTags.some((existing) => normalizeTag(existing) === normalizedDraft);
  const hint = !valid
    ? labels.tagCharsetHint
    : merges
      ? labels.renameTagMergeHint(normalizedDraft)
      : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className={surfaceClassName}>
        <DialogHeader>
          <DialogTitle>{labels.renameTagTitle}</DialogTitle>
          <DialogDescription>{labels.renameTagDescription}</DialogDescription>
        </DialogHeader>
        <FieldLabelRow
          layout="inline"
          fill
          label={labels.renameTagNameLabel}
          htmlFor={inputId}
          description={
            hint ? (
              <span id={hintId} role="status">
                {hint}
              </span>
            ) : undefined
          }
        >
          <Input
            id={inputId}
            value={draft}
            {...NO_AUTOFILL}
            aria-invalid={valid ? undefined : true}
            aria-describedby={hint ? hintId : undefined}
            onChange={(event) => setDraft(event.target.value)}
          />
        </FieldLabelRow>
        <DialogFooter>
          <Button type="button" variant="outline" label={labels.dialogCancel} onClick={onClose} />
          <Button
            type="button"
            variant="primary"
            label={labels.renameTagConfirm}
            disabled={unchanged || !valid}
            onClick={() => {
              if (unchanged || !valid) return;
              onRename(draft);
              onClose();
            }}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
