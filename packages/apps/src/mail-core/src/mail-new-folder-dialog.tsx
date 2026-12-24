import { useState } from "react";
import { useResetOnOpen } from "@/hooks/use-reset-on-open";
import type { MailAccount, MailMailbox } from "@/lib/models/mail-types";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { RecordDialog } from "@/ui/record-dialog";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";

/**
 * A new folder at the top of a mailbox, from the sidebar's create menu. With more than one
 * mailbox it asks which; the folder opens once the server has it.
 */
export function MailNewFolderDialog({
  open,
  onOpenChange,
  L,
  accounts,
  defaultAccountId,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  L: MailUILabels;
  accounts: readonly MailAccount[];
  defaultAccountId: string | null;
  onCreate: (accountId: string, name: string) => Promise<MailMailbox | null>;
}) {
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState(defaultAccountId ?? accounts[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  useResetOnOpen(open, () => {
    setName("");
    setAccountId(defaultAccountId ?? accounts[0]?.id ?? "");
    setBusy(false);
  });
  const trimmed = name.trim();
  return (
    <RecordDialog
      open={open}
      onOpenChange={onOpenChange}
      title={L.newFolderTitle}
      busy={busy}
      canSave={trimmed !== "" && accountId !== ""}
      saveLabel={L.newFolderCreate}
      cancelLabel={L.newFolderCancel}
      onSave={async () => {
        setBusy(true);
        let created: MailMailbox | null = null;
        try {
          created = await onCreate(accountId, trimmed);
        } finally {
          setBusy(false);
        }
        if (created) onOpenChange(false);
      }}
    >
      <FieldLabelRow layout="inline" fill label={L.newFolderName} htmlFor="mail-new-folder-name">
        <Input
          id="mail-new-folder-name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </FieldLabelRow>
      {accounts.length > 1 ? (
        <FieldLabelRow layout="inline" label={L.newFolderAccount}>
          <Select value={accountId} onValueChange={setAccountId}>
            <CollectionGhostSelectTrigger aria-label={L.newFolderAccount} label={<SelectValue />} />
            <SelectContent align="end">
              {accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldLabelRow>
      ) : null}
    </RecordDialog>
  );
}
