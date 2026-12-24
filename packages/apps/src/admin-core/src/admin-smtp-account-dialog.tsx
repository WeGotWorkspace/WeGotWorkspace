import { useState } from "react";
import { useResetOnOpen } from "@/hooks/use-reset-on-open";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { RecordDialog } from "@/ui/record-dialog";
import { ServerConnectionFields } from "@/ui/server-connection-fields";
import { MAIL_DELIVERY_PLACEHOLDER_FROM } from "@/lib/models/admin-mail-delivery";
import { SECURITY_OPTIONS } from "@/admin-core/src/admin-workspace-utils";

export type SmtpAccountDraft = {
  host: string;
  port: number;
  security: string;
  username: string;
  /** Empty keeps the stored password. */
  password: string;
  from: string;
};

export type AdminSmtpAccountDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: Omit<SmtpAccountDraft, "password">;
  passwordSet: boolean;
  /** Stores the whole account in one go; resolves false when it could not be stored. */
  onSave: (draft: SmtpAccountDraft) => Promise<boolean>;
};

/** One SMTP account, set up in one go (a record, so Cancel and Save, not autosave). */
export function AdminSmtpAccountDialog({
  open,
  onOpenChange,
  initial,
  passwordSet,
  onSave,
}: AdminSmtpAccountDialogProps) {
  const [draft, setDraft] = useState<SmtpAccountDraft>({ ...initial, password: "" });
  const [replacing, setReplacing] = useState(false);
  const [saving, setSaving] = useState(false);
  useResetOnOpen(open, () => {
    setDraft({ ...initial, password: "" });
    setReplacing(!passwordSet);
    setSaving(false);
  });

  const patch = (next: Partial<SmtpAccountDraft>) =>
    setDraft((current) => ({ ...current, ...next }));
  const canSave = draft.host.trim() !== "" && draft.port > 0;

  const save = async () => {
    setSaving(true);
    try {
      if (await onSave({ ...draft, host: draft.host.trim() })) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <RecordDialog
      open={open}
      onOpenChange={onOpenChange}
      title="SMTP account"
      className="admin-dialog-surface"
      busy={saving}
      canSave={canSave}
      onSave={save}
    >
      <ServerConnectionFields
        values={{
          host: draft.host,
          port: draft.port === 0 ? "" : String(draft.port),
          security: draft.security,
          username: draft.username,
          password: draft.password,
        }}
        onChange={({ port, ...rest }) =>
          patch({ ...rest, ...(port === undefined ? {} : { port: Number(port) || 0 }) })
        }
        securityOptions={SECURITY_OPTIONS}
        hostPlaceholder="smtp.example.com"
        portPlaceholder="587"
        usernameHint="Empty for a local relay."
        passwordStored={passwordSet}
        replacingPassword={replacing}
        onReplacePassword={() => setReplacing(true)}
      />
      <FieldLabelRow layout="inline" fill label="From address" htmlFor="admin-smtp-from">
        <Input
          id="admin-smtp-from"
          type="email"
          {...NO_AUTOFILL}
          placeholder={MAIL_DELIVERY_PLACEHOLDER_FROM}
          value={draft.from}
          onChange={(event) => patch({ from: event.currentTarget.value })}
        />
      </FieldLabelRow>
    </RecordDialog>
  );
}
