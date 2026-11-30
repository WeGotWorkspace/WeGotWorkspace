import { useEffect, useRef, useState } from "react";
import { AutosaveStatusProvider, AutosaveStatusTag, useTrackAutosave } from "@/ui/autosave-status";
import { Button } from "@/button/src/button";
import { TagGroup } from "@/tag/src/tag";
import { isValidNewTag } from "@/lib/tags/tag-rules";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";

export type TagEditDialogLabels = {
  title: string;
  description: string;
  done: string;
  add: string;
  addAria: string;
  removeAria: (label: string) => string;
  rejectHint: string;
};

type TagEditDialogProps = {
  open: boolean;
  labels: TagEditDialogLabels;
  /** The item's tags now: the chips follow the write as it lands. */
  tags: readonly string[];
  /** Tags in use elsewhere, offered while typing. */
  suggestions?: readonly string[];
  /** Read-only when no handlers are given. */
  /** A write that returns a promise is tracked: the header shows Saving, then Saved. */
  onAdd?: (tag: string) => Promise<unknown> | void;
  onRemove?: (tag: string) => Promise<unknown> | void;
  /** The app's dialog surface class (`docs-dialog-surface`). */
  surfaceClassName?: string;
  onClose: () => void;
};

/**
 * Edit the tags of one item in a dialog, for apps with no details panel (Docs). The same
 * editor and chips as the panel; edits are written as they are made, so there is only Done.
 */
export function TagEditDialog(props: TagEditDialogProps) {
  // The status provider sits outside the dialog: inside, it would hide the header and footer
  // from the surface, which then puts them in the body with no gap around the tags. A new
  // provider per opening starts without the last opening's Saved (and keeps the close animation).
  const [openings, setOpenings] = useState(0);
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) setOpenings((count) => count + 1);
  }
  return (
    <AutosaveStatusProvider key={openings}>
      <TagEditSurface {...props} />
    </AutosaveStatusProvider>
  );
}

function TagEditSurface({
  open,
  labels,
  tags,
  suggestions,
  onAdd,
  onRemove,
  surfaceClassName,
  onClose,
}: TagEditDialogProps) {
  const editable = Boolean(onAdd && onRemove);
  // Every edit saves on its own: the header tag shows Saving, then Saved, or Unsaved on a failure.
  const track = useTrackAutosave();
  const tracked = (write?: (tag: string) => Promise<unknown> | void) =>
    write
      ? (tag: string) => {
          // The failure is shown by the Unsaved tag (and by the caller's own error message).
          void track(async () => write(tag)).catch(() => undefined);
        }
      : undefined;
  // A tag added here goes last; the list is A–Z only when the dialog is opened again.
  const order = useRef<string[]>([]);
  useEffect(() => {
    if (!open) order.current = [];
  }, [open]);
  const present = new Set(tags);
  const kept = order.current.filter((tag) => present.has(tag));
  const keptSet = new Set(kept);
  order.current = [...kept, ...tags.filter((tag) => !keptSet.has(tag))];
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className={surfaceClassName}>
        <DialogHeader end={<AutosaveStatusTag />}>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.description}</DialogDescription>
        </DialogHeader>
        <TagGroup
          size="lg"
          tags={order.current}
          keepChipOrder
          readonly={!editable}
          suggestions={suggestions ? [...suggestions] : undefined}
          acceptTag={isValidNewTag}
          rejectHint={labels.rejectHint}
          addPlaceholder={labels.add}
          addAriaLabel={labels.addAria}
          removeAriaLabelFor={labels.removeAria}
          onAddTag={tracked(onAdd)}
          onRemoveTag={tracked(onRemove)}
        />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {labels.done}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
