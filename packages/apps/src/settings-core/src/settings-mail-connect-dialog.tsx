import { useId, type ReactNode } from "react";
import { Button } from "@/button/src/button";
import { StepperDialog, type StepperDialogStep } from "@/stepper-dialog/src/stepper-dialog";
import {
  mailAccountLabels,
  usualMailPort,
  type MailServerFormValues,
} from "@/settings-core/src/settings-mail-account-form";
import {
  mailConnectLabels as labels,
  type MailConnectNotice,
} from "@/settings-core/src/settings-mail-connect-flow";
import {
  useMailConnectFlow,
  type MailConnectFlow,
} from "@/settings-core/src/use-mail-connect-flow";
import type { MailAccountController } from "@/settings-core/src/use-settings-mail-account";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { ServerConnectionFields } from "@/ui/server-connection-fields";
import "./settings-incoming-email-pane.css";

const SECURITY_OPTIONS = [
  { value: "ssl", label: mailAccountLabels.securitySsl },
  { value: "starttls", label: mailAccountLabels.securityStarttls },
] as const;

/**
 * Connect a mailbox in as little typing as possible (#401): name, address and password first;
 * the server finds the mail servers. Only when it cannot do the two host names follow, and only
 * when those fail the full settings. Personal and Team mailboxes use the same dialog.
 */
export function SettingsMailConnectDialog({
  open,
  onOpenChange,
  title,
  controller,
  prefill,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  controller: MailAccountController;
  prefill: { name?: string; email?: string };
}) {
  const flow = useMailConnectFlow({
    open,
    controller,
    prefill,
    onConnected: () => onOpenChange(false),
  });
  const actionLabel = flow.busy ? labels.connecting : labels.connect;
  const steps: StepperDialogStep[] = [
    {
      id: "sign-in",
      title,
      dotLabel: labels.signIn.dot,
      actionLabel,
      content: <SignInStep flow={flow} />,
    },
    {
      id: "servers",
      title: labels.servers.title,
      dotLabel: labels.servers.dot,
      actionLabel,
      content: <ServersStep flow={flow} />,
    },
    {
      id: "manual",
      title: labels.manual.title,
      dotLabel: labels.manual.dot,
      actionLabel,
      content: <ManualStep flow={flow} />,
    },
  ];
  return (
    <StepperDialog
      open={open}
      steps={steps}
      labels={labels.stepper}
      finishLabel={labels.connect}
      step={flow.step}
      busy={flow.busy}
      onNext={flow.next}
      onBack={flow.back}
      onFinish={flow.finish}
      onCancel={() => onOpenChange(false)}
    />
  );
}

/** Enter in any field moves on, like the primary button. */
function StepForm({ flow, children }: { flow: MailConnectFlow; children: ReactNode }) {
  return (
    <form
      noValidate
      className="settings-mail-connect__form"
      onSubmit={(event) => {
        event.preventDefault();
        if (flow.busy) return;
        if (flow.step === 2) flow.finish();
        else flow.next();
      }}
    >
      {children}
      {/* Lets Enter submit; the dialog's own footer holds the visible buttons. */}
      <button type="submit" hidden aria-hidden tabIndex={-1} />
    </form>
  );
}

function Notice({ notice }: { notice: MailConnectNotice }) {
  if (!notice) return null;
  if (notice.kind === "error") {
    return (
      <p className="settings-incoming-email__failure" role="alert">
        {notice.text}
      </p>
    );
  }
  return (
    <p className="settings-mail-connect__note" role="alert">
      {labels.appPassword(notice.provider)}{" "}
      <a href={notice.helpUrl} target="_blank" rel="noreferrer noopener">
        {labels.appPasswordLink}
      </a>
    </p>
  );
}

/** For screen readers: the Connect button shows the spinner. */
function Searching({ flow, text }: { flow: MailConnectFlow; text: string }) {
  return flow.searching ? (
    <p className="sr-only" role="status">
      {text}
    </p>
  ) : null;
}

function TextRow({
  label,
  description,
  placeholder,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  description?: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email" | "password";
}) {
  const id = useId();
  return (
    <FieldLabelRow layout="inline" fill label={label} description={description} htmlFor={id}>
      <Input
        id={id}
        {...(type === "password"
          ? { variant: "password" as const, autoComplete: "current-password" }
          : { ...NO_AUTOFILL, type })}
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </FieldLabelRow>
  );
}

function SignInStep({ flow }: { flow: MailConnectFlow }) {
  const { signIn, setSignIn } = flow;
  return (
    <StepForm flow={flow}>
      <p className="settings-incoming-email__note">{labels.signIn.intro}</p>
      <TextRow
        label={mailAccountLabels.name}
        value={signIn.name}
        onChange={(name) => setSignIn((current) => ({ ...current, name }))}
      />
      <TextRow
        label={mailAccountLabels.email}
        type="email"
        value={signIn.email}
        onChange={(email) => setSignIn((current) => ({ ...current, email }))}
      />
      <TextRow
        label={labels.signIn.password}
        description={labels.signIn.passwordHint}
        type="password"
        value={signIn.password}
        onChange={(password) => setSignIn((current) => ({ ...current, password }))}
      />
      <Searching flow={flow} text={labels.signIn.searching} />
      <Notice notice={flow.notice} />
      {flow.canEnterSettings ? (
        <Button type="button" variant="link" onClick={flow.enterSettings}>
          {labels.enterSettings}
        </Button>
      ) : null}
    </StepForm>
  );
}

function ServersStep({ flow }: { flow: MailConnectFlow }) {
  const { hosts, setHosts } = flow;
  return (
    <StepForm flow={flow}>
      <p className="settings-incoming-email__note">{labels.servers.intro}</p>
      <TextRow
        label={labels.servers.imapHost}
        placeholder={mailAccountLabels.imapHostPlaceholder}
        value={hosts.imap}
        onChange={(imap) => setHosts((current) => ({ ...current, imap }))}
      />
      <TextRow
        label={labels.servers.smtpHost}
        placeholder={mailAccountLabels.smtpHostPlaceholder}
        value={hosts.smtp}
        onChange={(smtp) => setHosts((current) => ({ ...current, smtp }))}
      />
      <Searching flow={flow} text={labels.servers.searching} />
      <Notice notice={flow.notice} />
    </StepForm>
  );
}

function ManualStep({ flow }: { flow: MailConnectFlow }) {
  const { manual, setManual } = flow;
  const server = (kind: "imap" | "smtp") => (
    <ServerConnectionFields
      values={manual[kind]}
      onChange={(patch) =>
        setManual((current) => ({
          ...current,
          [kind]: { ...current[kind], ...patch } as MailServerFormValues,
        }))
      }
      securityOptions={SECURITY_OPTIONS}
      hostLabel={mailAccountLabels.host}
      hostPlaceholder={
        kind === "imap"
          ? mailAccountLabels.imapHostPlaceholder
          : mailAccountLabels.smtpHostPlaceholder
      }
      portPlaceholder={String(usualMailPort(kind, manual[kind].security))}
      // An empty outgoing username uses the incoming one: the field shows which.
      usernamePlaceholder={kind === "smtp" ? manual.imap.username : undefined}
      // A new account has no stored password: both password fields show.
      passwordStored={false}
      replacingPassword
      onReplacePassword={() => undefined}
    />
  );
  return (
    <StepForm flow={flow}>
      <p className="settings-incoming-email__note">{labels.manual.intro}</p>
      <h3 className="settings-mail-account__section">{mailAccountLabels.incoming}</h3>
      {server("imap")}
      <h3 className="settings-mail-account__section">{mailAccountLabels.outgoing}</h3>
      {server("smtp")}
      <Notice notice={flow.notice} />
    </StepForm>
  );
}
