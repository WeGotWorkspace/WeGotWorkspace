import type { ReactNode } from "react";
import { Button } from "@/button/src/button";
import {
  DestinationPickerNewFolderButton,
  type DestinationPickerNewFolderControl,
} from "@/destination-picker/src/destination-picker-new-folder";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";

export type DestinationPickerDialogProps = {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description: ReactNode;
  /** The portaled surface's app theme class (`drive-dialog-surface`, `mail-dialog-surface`). */
  surfaceClassName: string;
  /** The picker's *New folder* control; with a label, the button sits at the footer's start. */
  newFolder?: { label: string; control: DestinationPickerNewFolderControl | null };
  /** Another action at the footer's start (Docs' image *Upload*). */
  footerStart?: ReactNode;
  cancelLabel: string;
  confirmLabel: ReactNode;
  confirmDisabled: boolean;
  onConfirm: () => void;
  /** The picker (mounted only while open, so each opening starts afresh). */
  children: ReactNode;
};

/**
 * The one dialog around every folder picker in the suite (Drive and Docs' Move to and file
 * select, Mail's Move): title and description, the picker, then *New folder* at the start
 * and Cancel and the confirm action at the end.
 */
export function DestinationPickerDialog({
  open,
  onClose,
  title,
  description,
  surfaceClassName,
  newFolder,
  footerStart,
  cancelLabel,
  confirmLabel,
  confirmDisabled,
  onConfirm,
  children,
}: DestinationPickerDialogProps) {
  const creating = Boolean(newFolder?.control?.creating);
  const disabled = confirmDisabled || creating;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={surfaceClassName}
        // Escape in the folder-name field drops that row, not the dialog.
        onEscapeKeyDown={(event) => {
          if (newFolder?.control?.active) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open ? children : null}
        <DialogFooter>
          {footerStart ? <div className="mr-auto">{footerStart}</div> : null}
          {newFolder ? (
            <div className="mr-auto">
              <DestinationPickerNewFolderButton
                label={newFolder.label}
                control={newFolder.control}
              />
            </div>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={() => {
              if (!disabled) onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
