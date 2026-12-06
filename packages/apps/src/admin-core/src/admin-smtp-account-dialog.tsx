import { useEffect, useRef, useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow as FormField } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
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

/**
 * One SMTP account, set up in one go (a record, so Cancel and Save, not autosave).
 */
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

  // Reset once per opening; later prop updates (our own save) must not clobber the draft.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setDraft({ ...initial, password: "" });
    setReplacing(!passwordSet);
    setSaving(false);
  }, [open, initial, passwordSet]);

  const patch = (next: Partial<SmtpAccountDraft>) =>
    setDraft((current) => ({ ...current, ...next }));
  const canSave = draft.host.trim() !== "" && draft.port > 0;

  const submit = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      if (await onSave({ ...draft, host: draft.host.trim() })) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="admin-dialog-surface">
        <DialogHeader>
          <DialogTitle>SMTP account</DialogTitle>
        </DialogHeader>
        <FormField layout="inline" fill label="Host" htmlFor="admin-smtp-host">
          <Input
            id="admin-smtp-host"
            {...NO_AUTOFILL}
            placeholder="smtp.example.com"
            value={draft.host}
            onChange={(event) => patch({ host: event.currentTarget.value })}
          />
        </FormField>
        <FormField layout="inline" label="Port" htmlFor="admin-smtp-port">
          <span className="admin-row-actions">
            <Input
              id="admin-smtp-port"
              type="number"
              className="admin-number-input"
              value={String(draft.port)}
              onChange={(event) => patch({ port: Number(event.currentTarget.value) || 0 })}
            />
            <Select value={draft.security} onValueChange={(security) => patch({ security })}>
              <CollectionGhostSelectTrigger
                id="admin-smtp-security"
                aria-label="Security"
                label={<SelectValue />}
              />
              <SelectContent align="end">
                {SECURITY_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </span>
        </FormField>
        <FormField
          layout="inline"
          fill
          label="Username"
          description="Empty for a local relay."
          htmlFor="admin-smtp-username"
        >
          <Input
            id="admin-smtp-username"
            {...NO_AUTOFILL}
            value={draft.username}
            onChange={(event) => patch({ username: event.currentTarget.value })}
          />
        </FormField>
        <FormField layout="inline" fill label="Password" htmlFor="admin-smtp-password">
          {replacing ? (
            <Input
              id="admin-smtp-password"
              variant="password"
              autoComplete="new-password"
              value={draft.password}
              onChange={(event) => patch({ password: event.currentTarget.value })}
            />
          ) : (
            <span className="admin-value-control">
              <span className="admin-smtp-secret">
                <span aria-hidden>••••••••</span> Saved
              </span>
              <Button label="Replace" variant="ghost" onClick={() => setReplacing(true)} />
            </span>
          )}
        </FormField>
        <FormField layout="inline" fill label="From address" htmlFor="admin-smtp-from">
          <Input
            id="admin-smtp-from"
            type="email"
            {...NO_AUTOFILL}
            placeholder={MAIL_DELIVERY_PLACEHOLDER_FROM}
            value={draft.from}
            onChange={(event) => patch({ from: event.currentTarget.value })}
          />
        </FormField>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!canSave || saving} onClick={() => void submit()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
