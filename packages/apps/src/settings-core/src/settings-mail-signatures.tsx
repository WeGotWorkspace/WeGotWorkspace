import { useId, useRef, useState } from "react";
import { Circle, EllipsisVertical } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useResetOnOpen } from "@/hooks/use-reset-on-open";
import { mailPrefsLabels as T } from "@/lib/mail-prefs";
import { workspaceLabels } from "@/lib/workspace/workspace-labels";
import type { MailSignature } from "@/lib/mail/mail-signatures";
import type { MailAccount } from "@/lib/models/mail-types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { RecordDialog } from "@/ui/record-dialog";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";
import "@/settings-core/src/settings-mail-signatures.css";

/** A mailbox as the sidebar in Mail names it: Personal, or the Team's name. */
export function mailboxName(account: MailAccount): string {
  return account.kind === "personal" ? T.personalMailbox : account.name;
}

function newSignatureId(): string {
  return `sig-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const NONE: readonly string[] = [];
const NO_RENAMES: Readonly<Record<string, string>> = {};

type Editing = { signature: MailSignature; isNew: boolean } | null;

/**
 * Settings → Mail → Signatures: the signatures you wrote, each with the mailboxes compose offers
 * it for. The first that fits a mailbox is the one compose starts with; compose can switch.
 * They live in your account and change offline too: one waiting to sync gets the quiet pending
 * dot, one the server refused says so in its row.
 */
export function SettingsMailSignatures({
  value,
  onChange,
  accounts,
  editing,
  onEditingChange,
  pendingIds = NONE,
  failedIds = NONE,
  renamed = NO_RENAMES,
}: {
  value: readonly MailSignature[];
  onChange: (signatures: MailSignature[]) => void;
  accounts: readonly MailAccount[];
  /** Changed on this device, not on the server yet. */
  pendingIds?: readonly string[];
  /** Refused by the server (a size limit). */
  failedIds?: readonly string[];
  /** A new signature's device id => the id the server gave it, for a dialog or confirm opened before. */
  renamed?: Readonly<Record<string, string>>;
  /** Kept by the pane: its New signature button opens the same dialog. */
  editing: Editing;
  onEditingChange: (editing: Editing) => void;
}) {
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  // A confirm outlives renders: it reads the latest list and ids when confirmed.
  const latest = useRef({ value, renamed, onChange });
  latest.current = { value, renamed, onChange };
  const where = (signature: MailSignature) => {
    const names = accounts
      .filter((account) => signature.accountIds.includes(account.id))
      .map(mailboxName);
    return names.length > 0 ? names.join(", ") : T.signatureNoMailboxes;
  };

  return (
    <>
      {value.length === 0 ? (
        <p className="settings-mail-signatures__empty">{T.signaturesEmpty}</p>
      ) : null}
      {value.map((signature) => (
        <FieldLabelRow
          key={signature.id}
          layout="inline"
          label={signature.name}
          description={
            failedIds.includes(signature.id) ? (
              <span className="settings-mail-signatures__failed">{T.signaturesSaveError}</span>
            ) : (
              <span className="settings-mail-signatures__where">
                {where(signature)}
                {pendingIds.includes(signature.id) ? (
                  <span
                    className="settings-mail-signatures__pending-dot"
                    role="img"
                    aria-label={workspaceLabels.sync.pending}
                  >
                    <Circle className="size-2.5" fill="currentColor" strokeWidth={0} />
                  </span>
                ) : null}
              </span>
            )
          }
        >
          <span className="settings-mail-signatures__actions">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              label={T.signatureEdit}
              aria-label={`${T.signatureEdit}: ${signature.name}`}
              onClick={() => onEditingChange({ signature, isNew: false })}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  type="button"
                  variant="ghost"
                  label={T.signatureMore(signature.name)}
                  icon={<EllipsisVertical aria-hidden />}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  className="menu-item--severity-danger menu-item--interactive"
                  onSelect={() =>
                    requestConfirm({
                      title: T.signatureDeleteTitle,
                      description: T.signatureDeleteDescription,
                      confirmLabel: T.signatureDelete,
                      cancelLabel: T.cancel,
                      variant: "destructive",
                      onConfirm: () => {
                        const now = latest.current;
                        const id = now.renamed[signature.id] ?? signature.id;
                        now.onChange(now.value.filter((item) => item.id !== id));
                      },
                    })
                  }
                >
                  {T.signatureDelete}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </FieldLabelRow>
      ))}
      <SignatureDialog
        editing={editing}
        accounts={accounts}
        onOpenChange={(open) => {
          if (!open) onEditingChange(null);
        }}
        onSave={(edited) => {
          // A new signature may have got its server id while the dialog was open.
          const signature = { ...edited, id: renamed[edited.id] ?? edited.id };
          const exists = value.some((item) => item.id === signature.id);
          onChange(
            exists
              ? value.map((item) => (item.id === signature.id ? signature : item))
              : [...value, signature],
          );
          onEditingChange(null);
        }}
      />
      {confirmDialog}
    </>
  );
}

/** A new signature: for every mailbox, named so the list tells it apart. */
export function newMailSignature(
  existing: readonly MailSignature[],
  accounts: readonly MailAccount[],
): MailSignature {
  const name =
    existing.length === 0
      ? T.signatureNameDefault
      : `${T.signatureNameDefault} ${existing.length + 1}`;
  return {
    id: newSignatureId(),
    name,
    text: "",
    accountIds: accounts.map((account) => account.id),
  };
}

function SignatureDialog({
  editing,
  accounts,
  onOpenChange,
  onSave,
}: {
  editing: Editing;
  accounts: readonly MailAccount[];
  onOpenChange: (open: boolean) => void;
  onSave: (signature: MailSignature) => void;
}) {
  const open = editing !== null;
  const [draft, setDraft] = useState<MailSignature | null>(editing?.signature ?? null);
  const [failure, setFailure] = useState<string | null>(null);
  const nameId = useId();
  const textId = useId();
  useResetOnOpen(open, () => {
    setDraft(editing?.signature ?? null);
    setFailure(null);
  });
  const current = draft ?? editing?.signature ?? null;

  return (
    <RecordDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing?.isNew ? T.signatureNewTitle : T.signatureEditTitle}
      failure={failure}
      saveLabel={T.save}
      cancelLabel={T.cancel}
      onSave={() => {
        if (!current) return;
        if (!current.text.trim()) {
          setFailure(T.signatureTextRequired);
          return;
        }
        onSave({ ...current, name: current.name.trim() || T.signatureNameDefault });
      }}
    >
      {current ? (
        <>
          <FieldLabelRow layout="inline" fill label={T.signatureName} htmlFor={nameId}>
            <Input
              id={nameId}
              {...NO_AUTOFILL}
              value={current.name}
              onChange={(event) => {
                const name = event.currentTarget.value;
                setDraft({ ...current, name });
              }}
            />
          </FieldLabelRow>
          <FieldLabelRow layout="inline" fill label={T.signatureText} htmlFor={textId}>
            <Textarea
              id={textId}
              rows={4}
              placeholder={T.signaturePlaceholder}
              value={current.text}
              onChange={(event) => {
                const text = event.currentTarget.value;
                setDraft({ ...current, text });
              }}
            />
          </FieldLabelRow>
          {accounts.length > 0 ? (
            <h3 className="settings-mail-signatures__section">{T.signatureUseIn}</h3>
          ) : null}
          {accounts.map((account) => (
            <MailboxSwitch
              key={account.id}
              label={mailboxName(account)}
              checked={current.accountIds.includes(account.id)}
              onCheckedChange={(on) =>
                setDraft({
                  ...current,
                  accountIds: on
                    ? [...current.accountIds, account.id]
                    : current.accountIds.filter((id) => id !== account.id),
                })
              }
            />
          ))}
        </>
      ) : null}
    </RecordDialog>
  );
}

function MailboxSwitch({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <FieldLabelRow layout="inline" label={label} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </FieldLabelRow>
  );
}
