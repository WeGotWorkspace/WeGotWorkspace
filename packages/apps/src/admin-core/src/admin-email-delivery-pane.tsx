import { useState } from "react";
import { EllipsisVertical, Send } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { Tag } from "@/tag/src/tag";
import { FieldLabelRow } from "@/ui/field-label-row";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import { MailDeliveryTestDialog } from "@/admin-core/src/mail-delivery-test-dialog";
import {
  AdminSmtpAccountDialog,
  type SmtpAccountDraft,
} from "@/admin-core/src/admin-smtp-account-dialog";
import { SECURITY_OPTIONS } from "@/admin-core/src/admin-workspace-utils";
import type { AdminControllerState } from "@/admin-core/src/use-admin-controller";
import { useAdminSettingsEditor } from "@/admin-core/src/use-admin-settings-autosave";

const TRANSPORT_LABELS: Record<string, string> = {
  smtp: "SMTP",
  php: "PHP mail()",
  sendmail: "Sendmail",
};

export type AdminEmailDeliveryPaneProps = {
  controller: AdminControllerState;
};

export function AdminEmailDeliveryPane({ controller }: AdminEmailDeliveryPaneProps) {
  const delivery = controller.mailDelivery;
  const capability = delivery.capability;
  const config = delivery.config;
  const form = controller.settingsForm;
  const { run } = useAdminSettingsEditor();
  const [accountOpen, setAccountOpen] = useState(false);
  const [testSendOpen, setTestSendOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const lastTest = delivery.lastTestSend;
  const hasSmtp = config.smtpHost.trim() !== "";
  const securityLabel =
    SECURITY_OPTIONS.find((option) => option.value === config.smtpSecurity)?.label ??
    config.smtpSecurity;
  const fallbackTransport =
    TRANSPORT_LABELS[capability.selectedTransport ?? ""] ?? "Server default";

  /** Whether mail can go out, and whether it is likely to arrive. */
  const status = !capability.canSubmit
    ? { label: "Cannot send", tone: "warning" as const }
    : capability.selectedTransport !== "smtp" || !capability.probes.fromConfigured
      ? { label: "May land in spam", tone: "warning" as const }
      : { label: "Can send", tone: "success" as const };

  /** Shows the new account in the form at once so a later autosave cannot send the old one. */
  const saveAccount = async (draft: SmtpAccountDraft): Promise<boolean> => {
    const next = {
      ...form,
      mailDeliveryTransport: "auto",
      mailDeliverySmtpHost: draft.host,
      mailDeliverySmtpPort: draft.port,
      mailDeliverySmtpSecurity: draft.security,
      mailDeliverySmtpUsername: draft.username,
      mailDeliverySmtpPassword: draft.password,
      mailDeliveryFrom: draft.from,
    };
    controller.setSettingsForm(next);
    const ok = await run(() => controller.actions.autosaveSettings(next));
    if (!ok) controller.setSettingsForm(form);
    return ok;
  };

  const removeAccount = async () => {
    const next = {
      ...form,
      mailDeliveryTransport: "auto",
      mailDeliverySmtpHost: "",
      mailDeliverySmtpUsername: "",
    };
    controller.setSettingsForm(next);
    try {
      await run(() => controller.actions.clearMailDeliverySmtpPassword(next));
    } catch {
      // The action already reported the error.
      controller.setSettingsForm(form);
    }
  };

  return (
    <>
      <WorkspacePageSection title="Sending" icon={<Send aria-hidden />}>
        <FieldLabelRow
          layout="inline"
          label={hasSmtp ? config.smtpHost : fallbackTransport}
          labelAccessory={<Tag label={status.label} tone={status.tone} dot />}
          description={
            hasSmtp
              ? [
                  `Port ${config.smtpPort} · ${securityLabel}`,
                  config.smtpUsername ? `Signed in as ${config.smtpUsername}` : null,
                  config.from ? `From ${config.from}` : null,
                  lastTest
                    ? `${lastTest.accepted ? "Test accepted" : "Test not accepted"} ${formatListDateTime(lastTest.at)}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : capability.canSubmit
                ? "No SMTP account. Mail from this server often lands in spam."
                : "No SMTP account. Set one up to send mail."
          }
        >
          <span className="admin-row-actions">
            <Button
              label={hasSmtp ? "Edit" : "Set up SMTP"}
              variant={hasSmtp ? "ghost" : "outline"}
              size="sm"
              onClick={() => setAccountOpen(true)}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  type="button"
                  variant="ghost"
                  label="More options: SMTP account"
                  icon={<EllipsisVertical aria-hidden />}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={!capability.canSubmit}
                  onSelect={() => setTestSendOpen(true)}
                >
                  Send test email
                </DropdownMenuItem>
                {hasSmtp ? (
                  <DropdownMenuItem
                    className="menu-item--severity-danger menu-item--interactive"
                    onSelect={() => setRemoveOpen(true)}
                  >
                    Remove account
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </FieldLabelRow>
        {capability.canSubmit ? null : (
          <p className="workspace-page-section__lead">
            Set up an SMTP account that works here. Until then, “Forgot password?” stays hidden.
          </p>
        )}
      </WorkspacePageSection>

      <AdminSmtpAccountDialog
        open={accountOpen}
        onOpenChange={setAccountOpen}
        initial={{
          host: config.smtpHost,
          port: hasSmtp ? config.smtpPort : 587,
          security: hasSmtp ? config.smtpSecurity || "starttls" : "starttls",
          username: config.smtpUsername,
          from: config.from,
        }}
        passwordSet={config.smtpPasswordSet}
        onSave={saveAccount}
      />

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent className="admin-dialog-surface">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the SMTP account?</AlertDialogTitle>
            <AlertDialogDescription>
              The host, sign-in and stored password are removed. Mail then goes out through the
              server's own transport, if it has one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                variant="outline"
                severity="danger"
                onClick={() => {
                  setRemoveOpen(false);
                  void removeAccount();
                }}
              >
                Remove
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <MailDeliveryTestDialog
        open={testSendOpen}
        onOpenChange={setTestSendOpen}
        onSubmit={async (to) => {
          if (await controller.actions.sendMailDeliveryTest(to)) {
            setTestSendOpen(false);
          }
        }}
      />
    </>
  );
}
