import { useCallback, useState } from "react";
import { Button } from "@/button/src/button";
import {
  DestinationPickerNewFolderButton,
  type DestinationPickerNewFolderControl,
} from "@/destination-picker/src/destination-picker-new-folder";
import type { MailMailbox } from "@/lib/models/mail-types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailFolderPicker } from "@/mail-core/src/mail-folder-picker";
import { mailboxLabel } from "@/mail-core/src/mail-mailbox-tree";

export type MailMoveDialogProps = {
  open: boolean;
  L: MailUILabels;
  /** The mailboxes of the account the conversations are in. */
  mailboxes: readonly MailMailbox[];
  accountName: string;
  /** Where the conversations are now; the picker starts beside it. */
  current: MailMailbox;
  count: number;
  onClose: () => void;
  onMove: (mailbox: MailMailbox) => void;
  /** Makes a folder (null parent = at the top); resolves with it, or null when refused. */
  onCreateFolder: (parentId: string | null, name: string) => Promise<MailMailbox | null>;
};

/**
 * Move conversations to a folder of the same account: a folder browser like Drive's move
 * dialog, with nested folders and *New folder*.
 */
export function MailMoveDialog({
  open,
  L,
  mailboxes,
  accountName,
  current,
  count,
  onClose,
  onMove,
  onCreateFolder,
}: MailMoveDialogProps) {
  const [destination, setDestination] = useState<MailMailbox | null>(current);
  const [newFolder, setNewFolder] = useState<DestinationPickerNewFolderControl | null>(null);
  const handleDestination = useCallback(
    (mailbox: MailMailbox | null) => setDestination(mailbox),
    [],
  );
  const same = destination?.id === current.id;
  const disabled = !destination || same || Boolean(newFolder?.creating);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="mail-dialog-surface"
        // Escape in the folder-name field drops that row, not the dialog.
        onEscapeKeyDown={(event) => {
          if (newFolder?.active) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{L.moveDialogTitle(count)}</DialogTitle>
          <DialogDescription>{L.moveDialogDescription}</DialogDescription>
        </DialogHeader>
        {open ? (
          <MailFolderPicker
            L={L}
            mailboxes={mailboxes}
            accountId={current.accountId}
            accountName={accountName}
            current={current}
            onDestinationChange={handleDestination}
            onCreateFolder={onCreateFolder}
            onNewFolderChange={setNewFolder}
            onConfirm={() => {
              if (!disabled && destination) {
                onMove(destination);
                onClose();
              }
            }}
          />
        ) : null}
        <DialogFooter>
          <div className="mr-auto">
            <DestinationPickerNewFolderButton label={L.moveNewFolder} control={newFolder} />
          </div>
          <Button variant="outline" onClick={onClose}>
            {L.dialogCancel}
          </Button>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={() => {
              if (!destination || disabled) return;
              onMove(destination);
              onClose();
            }}
          >
            {destination
              ? L.moveDialogConfirm(mailboxLabel(destination, L))
              : L.moveDialogConfirm("…")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
