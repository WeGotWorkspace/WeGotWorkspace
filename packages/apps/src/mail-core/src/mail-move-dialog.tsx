import { useCallback, useState } from "react";
import { DestinationPickerDialog } from "@/destination-picker/src/destination-picker-dialog";
import type { DestinationPickerNewFolderControl } from "@/destination-picker/src/destination-picker-new-folder";
import type { MailMailbox } from "@/lib/models/mail-types";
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
  const confirm = () => {
    if (!destination || same) return;
    onMove(destination);
    onClose();
  };
  return (
    <DestinationPickerDialog
      open={open}
      onClose={onClose}
      title={L.moveDialogTitle(count)}
      description={L.moveDialogDescription}
      surfaceClassName="mail-dialog-surface"
      newFolder={{ label: L.moveNewFolder, control: newFolder }}
      cancelLabel={L.dialogCancel}
      confirmLabel={L.moveDialogConfirm(destination ? mailboxLabel(destination, L) : "…")}
      confirmDisabled={!destination || same}
      onConfirm={confirm}
    >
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
          if (!newFolder?.creating) confirm();
        }}
      />
    </DestinationPickerDialog>
  );
}
