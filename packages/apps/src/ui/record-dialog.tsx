import type { ReactNode } from "react";
import { Button } from "@/button/src/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import "./record-dialog.css";

export type RecordDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** The surface class of the app the dialog opens in (for example `admin-dialog-surface`). */
  className?: string;
  children: ReactNode;
  /** Why the last save failed; stays until the next try. */
  failure?: string | null;
  /** A save is running: nothing closes the dialog and both buttons wait. */
  busy?: boolean;
  canSave?: boolean;
  saveLabel?: string;
  /** Shown instead of `saveLabel` while `busy`. */
  busyLabel?: string;
  cancelLabel?: string;
  /** Quiet text at the start of the button row ("Both servers are tested before saving"). */
  footerNote?: ReactNode;
  onSave: () => void | Promise<void>;
};

/**
 * A record edited in one go: title, fields, Cancel and Save. Enter saves. The caller keeps the
 * draft and closes the dialog when its save worked.
 */
export function RecordDialog({
  open,
  onOpenChange,
  title,
  description,
  className,
  children,
  failure,
  busy = false,
  canSave = true,
  saveLabel = "Save",
  busyLabel,
  cancelLabel = "Cancel",
  footerNote,
  onSave,
}: RecordDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className={className}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave && !busy) void onSave();
          }}
        >
          {children}
          {failure ? (
            <p className="record-dialog__failure" role="alert">
              {failure}
            </p>
          ) : null}
          <DialogFooter
            start={
              footerNote ? <p className="record-dialog__footer-note">{footerNote}</p> : undefined
            }
          >
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {cancelLabel}
            </Button>
            <Button type="submit" variant="primary" disabled={!canSave || busy}>
              {busy && busyLabel ? busyLabel : saveLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
