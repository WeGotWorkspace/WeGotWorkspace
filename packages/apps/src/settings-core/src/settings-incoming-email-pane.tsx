import { useState } from "react";
import { EllipsisVertical, Mail } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useResetOnOpen } from "@/hooks/use-reset-on-open";
import { incomingEmailLabels as labels } from "@/settings-core/src/settings-incoming-email-labels";
import {
  EMPTY_INCOMING_EMAIL_FORM,
  incomingEmailNeedsPasswordAgain,
  incomingEmailToForm,
  usualIncomingEmailPort,
  type IncomingEmailFormValues,
  type IncomingMailbox,
  type IncomingMailboxOperations,
} from "@/settings-core/src/settings-incoming-email-source";
import { SettingsInfoButton } from "@/settings-core/src/settings-info-button";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import {
  useSettingsIncomingEmail,
  type IncomingEmailBusy,
  type SettingsIncomingEmailController,
} from "@/settings-core/src/use-settings-incoming-email";
import { Tag, type TagTone } from "@/tag/src/tag";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FieldLabelRow } from "@/ui/field-label-row";
import { RecordDialog } from "@/ui/record-dialog";
import { ServerConnectionFields } from "@/ui/server-connection-fields";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import "./settings-incoming-email-pane.css";

/**
 * Settings → Incoming email (#1589): the IMAP mailbox apps read for the user. What an app
 * reads from it is that app's setting (Calendar: Invitation replies). Connect logs in to the mailbox first; nothing is stored when that
 * fails. Every login counts against a small server limit, so nothing logs in by itself: edits
 * wait for Test connection. Which folder an app reads is that app's own setting.
 */
export function SettingsIncomingEmailPane({
  operations,
}: {
  /** Stories and tests; the app uses the live REST resource (mock without an API). */
  operations?: IncomingMailboxOperations;
}) {
  const controller = useSettingsIncomingEmail(operations);
  return (
    <SettingsPaneCard title={labels.title} icon={<Mail aria-hidden />} action={<AboutMailbox />}>
      <IncomingEmailBody controller={controller} />
    </SettingsPaneCard>
  );
}

/** What apps read and which providers work: behind an info button, not on the page. */
function AboutMailbox() {
  return (
    <SettingsInfoButton label={labels.about}>
      <p>{labels.reading}</p>
      <p>{labels.providers}</p>
    </SettingsInfoButton>
  );
}

type IncomingEmailTagState = { label: string; tone?: TagTone; detail?: string | null };

function IncomingEmailTag({ label, tone, detail }: IncomingEmailTagState) {
  const tag = (
    <span
      role="status"
      tabIndex={detail ? 0 : undefined}
      aria-description={detail ?? undefined}
      className="settings-incoming-email__tag"
    >
      <Tag label={label} tone={tone} dot={tone !== undefined} />
    </span>
  );
  if (!detail) return tag;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tag}</TooltipTrigger>
      <TooltipContent className="settings-incoming-email__tooltip">{detail}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The connection state in a word or two, with what it cannot say in its tooltip. It shows the
 * server's last answer.
 */
function incomingEmailTag({
  mailbox,
  busy,
}: {
  mailbox: IncomingMailbox | null;
  busy: IncomingEmailBusy;
}): IncomingEmailTagState {
  if (busy === "connect") return { label: labels.tag.connecting, tone: "pending" };
  if (!mailbox) return { label: labels.tag.notConnected };
  if (busy === "save" || busy === "test") return { label: labels.tag.checking, tone: "pending" };
  if (busy === "disconnect") return { label: labels.tag.disconnecting, tone: "pending" };
  const detail = incomingEmailStatusLine(mailbox);
  if (!mailbox.active) return { label: labels.tag.paused, tone: "warning", detail };
  const error = incomingEmailError(mailbox);
  if (error && !REPLY_WAITING_ERRORS.has(error)) {
    return { label: labels.tag.failed, tone: "warning", detail };
  }
  // A reply that waits for its sender's DNS does not stop the connection: the detail says it.
  return { label: labels.tag.connected, tone: "success", detail };
}

/** Errors about one waiting reply, not about signing in to the mailbox. */
const REPLY_WAITING_ERRORS: ReadonlySet<string> = new Set(["dns_unavailable"]);

/**
 * The error to show, if any. `untrusted_server_unknown` is no longer reported (senders are
 * checked by DKIM without a trusted server) and only lingers until the next check.
 */
function incomingEmailError(mailbox: IncomingMailbox): string | null {
  const error = mailbox.lastError;
  return error && error !== "untrusted_server_unknown" ? error : null;
}

/** "13 Nov, 02:19"; the year only when it is not this year. */
function formatChecked(iso: string): string {
  const date = new Date(iso);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(thisYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** What the tag cannot say: the error, why it pauses, or when it last checked. */
function incomingEmailStatusLine(mailbox: IncomingMailbox): string | null {
  const checked = mailbox.lastCheckedAt
    ? labels.lastChecked(formatChecked(mailbox.lastCheckedAt))
    : null;
  if (!mailbox.active) return labels.statusPaused;
  const error = incomingEmailError(mailbox);
  if (error) {
    const reason = labels.errors[error] ?? labels.failed;
    return checked ? `${reason} ${checked}` : reason;
  }
  return checked;
}

function Failure({ text }: { text: string | null }) {
  return text ? (
    <p className="settings-incoming-email__failure" role="alert">
      {text}
    </p>
  ) : null;
}

const SECURITY_OPTIONS = [
  { value: "ssl", label: labels.securitySsl },
  { value: "starttls", label: labels.securityStarttls },
] as const;
const SECURITY_LABELS = { ssl: labels.securitySsl, starttls: labels.securityStarttls } as const;

/**
 * The mailbox as one row: its state, the server and who is signed in, with Edit (or Connect)
 * and a menu. Connecting and editing happen in one dialog, whose Save logs in first.
 */
function IncomingEmailBody({ controller }: { controller: SettingsIncomingEmailController }) {
  const { phase, retry, mailbox, busy, failure } = controller;
  const [dialogOpen, setDialogOpen] = useState(false);
  const { confirmDialog, requestConfirm } = useConfirmDialog();

  if (phase === "loading" || phase === "offline") {
    return (
      <p className="settings-incoming-email__note">
        {phase === "loading" ? labels.loading : labels.offline}
      </p>
    );
  }
  if (phase === "error") {
    return (
      <div className="settings-incoming-email__actions" role="alert">
        <p className="settings-incoming-email__note">{labels.loadError}</p>
        <Button type="button" variant="outline" size="sm" label={labels.retry} onClick={retry} />
      </div>
    );
  }

  const requestDisconnect = () =>
    requestConfirm({
      title: labels.disconnectTitle,
      description: labels.disconnectDescription,
      confirmLabel: labels.disconnect,
      cancelLabel: labels.cancel,
      variant: "destructive",
      onConfirm: () => void controller.disconnect(),
    });

  const state = incomingEmailTag({ mailbox, busy });
  const description = mailbox
    ? [
        `Port ${mailbox.port} · ${SECURITY_LABELS[mailbox.security]}`,
        `Signed in as ${mailbox.username}`,
        incomingEmailStatusLine(mailbox),
      ]
        .filter(Boolean)
        .join(" · ")
    : labels.notConnectedDescription;

  return (
    <>
      <FieldLabelRow
        layout="inline"
        label={mailbox ? mailbox.host : labels.noMailbox}
        labelAccessory={mailbox || busy ? <IncomingEmailTag {...state} /> : undefined}
        description={description}
      >
        <span className="settings-incoming-email__row-actions">
          <Button
            type="button"
            variant={mailbox ? "ghost" : "outline"}
            size="sm"
            label={mailbox ? labels.edit : labels.connect}
            disabled={busy !== null}
            onClick={() => setDialogOpen(true)}
          />
          {mailbox ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  type="button"
                  variant="ghost"
                  label={labels.moreOptions}
                  icon={<EllipsisVertical aria-hidden />}
                  disabled={busy !== null}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={controller.check}>{labels.check}</DropdownMenuItem>
                <DropdownMenuItem
                  className="menu-item--severity-danger menu-item--interactive"
                  onSelect={requestDisconnect}
                >
                  {labels.disconnect}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      </FieldLabelRow>
      <Failure text={failure} />
      <IncomingMailboxDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        mailbox={mailbox}
        busy={busy}
        save={controller.save}
      />
      {confirmDialog}
    </>
  );
}

/** Connects the mailbox or edits it: Save logs in first and stores nothing when that fails. */
function IncomingMailboxDialog({
  open,
  onOpenChange,
  mailbox,
  busy,
  save,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mailbox: IncomingMailbox | null;
  busy: IncomingEmailBusy;
  save: SettingsIncomingEmailController["save"];
}) {
  const [values, setValues] = useState<IncomingEmailFormValues>(EMPTY_INCOMING_EMAIL_FORM);
  const [replacing, setReplacing] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const working = busy === "connect" || busy === "save";
  useResetOnOpen(open, () => {
    setValues(incomingEmailToForm(mailbox));
    setReplacing(!mailbox);
    setFailure(null);
  });

  const submit = async () => {
    if (incomingEmailNeedsPasswordAgain(values, mailbox)) {
      setReplacing(true);
      setFailure(labels.passwordAgain);
      return;
    }
    setFailure(null);
    const failed = await save(values);
    if (failed) setFailure(failed);
    else onOpenChange(false);
  };

  return (
    <RecordDialog
      open={open}
      onOpenChange={onOpenChange}
      title={labels.dialogTitle}
      description={labels.dialogDescription}
      failure={failure}
      busy={working}
      saveLabel={mailbox ? labels.save : labels.connect}
      busyLabel={mailbox ? labels.checking : labels.connecting}
      onSave={submit}
    >
      <ServerConnectionFields
        values={values}
        onChange={(patch) =>
          setValues((current) => ({ ...current, ...patch }) as IncomingEmailFormValues)
        }
        securityOptions={SECURITY_OPTIONS}
        hostLabel={labels.host}
        hostHint={labels.hostHint}
        portPlaceholder={String(usualIncomingEmailPort(values.security as "ssl" | "starttls"))}
        portHint={labels.portHint}
        usernameHint={labels.usernameHint}
        passwordStored={mailbox !== null}
        replacingPassword={replacing}
        onReplacePassword={() => setReplacing(true)}
      />
    </RecordDialog>
  );
}
