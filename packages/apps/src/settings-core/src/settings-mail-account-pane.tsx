import { useId, useState } from "react";
import { EllipsisVertical } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useResetOnOpen } from "@/hooks/use-reset-on-open";
import type { MailAccountOperations, MailAccountOwner } from "@/lib/api/wgw/mail-account";
import type { MailFolderRoleOperations } from "@/lib/api/wgw/mail-folder-roles";
import type { SettingsGroup } from "@/lib/models/settings-types";
import { incomingEmailLabels } from "@/settings-core/src/settings-incoming-email-labels";
import { SettingsInfoButton } from "@/settings-core/src/settings-info-button";
import {
  mailAccountLabels as labels,
  mailAccountNeedsPasswordAgain,
  mailAccountToForm,
  usualMailPort,
  type MailAccountFormValues,
  type MailServerFormValues,
} from "@/settings-core/src/settings-mail-account-form";
import { SettingsMailConnectDialog } from "@/settings-core/src/settings-mail-connect-dialog";
import { SettingsMailDriveFolderDialog } from "@/settings-core/src/settings-mail-drive-folder-dialog";
import { mailDriveFolderLabels } from "@/settings-core/src/settings-mail-drive-folder-labels";
import { SettingsMailFoldersDialog } from "@/settings-core/src/settings-mail-folders-dialog";
import { mailFolderLabels } from "@/settings-core/src/settings-mail-folders-labels";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import {
  useSettingsMailAccount,
  type MailAccountController,
} from "@/settings-core/src/use-settings-mail-account";
import { Tag } from "@/tag/src/tag";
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
import { ServerConnectionFields } from "@/ui/server-connection-fields";
import "./settings-incoming-email-pane.css";

const GROUP_PREFIX = "principals/groups/";

function teamSlug(group: SettingsGroup): string {
  return group.id.startsWith(GROUP_PREFIX) ? group.id.slice(GROUP_PREFIX.length) : group.id;
}

const SECURITY_OPTIONS = [
  { value: "ssl", label: labels.securitySsl },
  { value: "starttls", label: labels.securityStarttls },
] as const;

/**
 * Settings → Mail → Mailboxes (#401): the user's own mailbox, and the mailbox of each Team they
 * are a Team admin of. Members of a Team read and send from its mailbox in Mail; only its Team
 * admins see it here.
 */
export function SettingsMailAccountPane({
  groups,
  user,
  operationsFor,
  foldersFor,
}: {
  groups: readonly SettingsGroup[];
  user: { displayName?: string; email?: string; username?: string };
  /** Stories and tests; the app uses the live REST resource (mock without an API). */
  operationsFor?: (owner: MailAccountOwner) => MailAccountOperations;
  /** Stories and tests: the folders of a mailbox; the app talks JMAP. */
  foldersFor?: (accountId: string) => MailFolderRoleOperations;
}) {
  const adminTeams = groups.filter((group) => group.isTeamAdmin);
  return (
    <SettingsPaneCard title={labels.title} action={<AboutMailboxes />}>
      <MailAccountRow
        owner={{ kind: "personal" }}
        title={labels.personal}
        prefill={{ name: user.displayName, email: user.email }}
        username={user.username ?? ""}
        operations={operationsFor?.({ kind: "personal" })}
        foldersFor={foldersFor}
      />
      {adminTeams.map((group) => {
        const owner: MailAccountOwner = { kind: "team", teamSlug: teamSlug(group) };
        return (
          <MailAccountRow
            key={group.id}
            owner={owner}
            title={labels.team(group.displayName)}
            hint={labels.teamHint}
            prefill={{ name: group.displayName }}
            username={user.username ?? ""}
            teamName={group.displayName}
            operations={operationsFor?.(owner)}
            foldersFor={foldersFor}
          />
        );
      })}
    </SettingsPaneCard>
  );
}

function AboutMailboxes() {
  return (
    <SettingsInfoButton label={labels.about}>
      <p>{labels.aboutBody}</p>
      <p>{labels.providers}</p>
    </SettingsInfoButton>
  );
}

function formatWhen(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

function MailAccountRow({
  owner,
  title,
  hint,
  prefill,
  username,
  teamName,
  operations,
  foldersFor,
}: {
  owner: MailAccountOwner;
  title: string;
  hint?: string;
  prefill: { name?: string; email?: string };
  /** For the Drive folder picker. */
  username: string;
  teamName?: string;
  operations?: MailAccountOperations;
  foldersFor?: (accountId: string) => MailFolderRoleOperations;
}) {
  const controller = useSettingsMailAccount(owner, operations);
  const { phase, account, busy, failure } = controller;
  // Kept from the click that opened it: connecting sets `account` before the dialog closes.
  const [dialog, setDialog] = useState<{ mode: "edit" | "connect"; open: boolean }>({
    mode: "connect",
    open: false,
  });
  const setDialogOpen = (open: boolean) => setDialog((current) => ({ ...current, open }));
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [driveFolderOpen, setDriveFolderOpen] = useState(false);
  const { confirmDialog, requestConfirm } = useConfirmDialog();

  if (phase !== "ready") {
    return (
      <FieldLabelRow
        layout="inline"
        label={title}
        description={
          phase === "loading"
            ? incomingEmailLabels.loading
            : phase === "offline"
              ? incomingEmailLabels.offline
              : incomingEmailLabels.loadError
        }
      >
        {phase === "error" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            label={incomingEmailLabels.retry}
            onClick={controller.retry}
          />
        ) : null}
      </FieldLabelRow>
    );
  }

  const tag = busy
    ? { label: labels.tag.working, tone: "pending" as const }
    : account?.status === "needs_attention"
      ? { label: labels.tag.attention, tone: "warning" as const }
      : account
        ? { label: labels.tag.connected, tone: "success" as const }
        : null;
  const attention =
    account?.status === "needs_attention" && account.lastError
      ? (labels.errors[account.lastError] ?? null)
      : null;
  const description = account
    ? [
        account.email,
        labels.signedInAs(account.imap.username ?? ""),
        attention,
        account.lastFetchedAt ? labels.lastFetched(formatWhen(account.lastFetchedAt)) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : (hint ?? labels.notConnected);

  return (
    <>
      <FieldLabelRow
        layout="inline"
        label={title}
        labelAccessory={
          tag ? (
            <span role="status" className="settings-incoming-email__tag">
              <Tag label={tag.label} tone={tag.tone} dot />
            </span>
          ) : undefined
        }
        description={description}
      >
        <span className="settings-incoming-email__row-actions">
          <Button
            type="button"
            variant={account ? "ghost" : "outline"}
            size="sm"
            label={account ? labels.edit : labels.connect}
            aria-label={`${account ? labels.edit : labels.connect}: ${title}`}
            disabled={busy !== null}
            onClick={() => setDialog({ mode: account ? "edit" : "connect", open: true })}
          />
          {account ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  type="button"
                  variant="ghost"
                  label={labels.moreOptions(title)}
                  icon={<EllipsisVertical aria-hidden />}
                  disabled={busy !== null}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={controller.check}>{labels.check}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFoldersOpen(true)}>
                  {mailFolderLabels.menuItem}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setDriveFolderOpen(true)}>
                  {mailDriveFolderLabels.menuItem}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="menu-item--severity-danger menu-item--interactive"
                  onSelect={() =>
                    requestConfirm({
                      title: labels.disconnectTitle,
                      description: labels.disconnectDescription,
                      confirmLabel: labels.disconnect,
                      cancelLabel: labels.cancel,
                      variant: "destructive",
                      onConfirm: () => void controller.disconnect(),
                    })
                  }
                >
                  {labels.disconnect}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      </FieldLabelRow>
      {failure ? (
        <p className="settings-incoming-email__failure" role="alert">
          {failure}
        </p>
      ) : null}
      {dialog.mode === "edit" ? (
        <MailAccountDialog
          open={dialog.open}
          onOpenChange={setDialogOpen}
          title={title}
          controller={controller}
          prefill={prefill}
        />
      ) : (
        <SettingsMailConnectDialog
          open={dialog.open}
          onOpenChange={setDialogOpen}
          title={title}
          controller={controller}
          prefill={prefill}
        />
      )}
      {account ? (
        <SettingsMailFoldersDialog
          open={foldersOpen}
          onOpenChange={setFoldersOpen}
          title={title}
          accountId={account.accountId}
          operations={foldersFor?.(account.accountId)}
        />
      ) : null}
      {account ? (
        <SettingsMailDriveFolderDialog
          open={driveFolderOpen}
          onOpenChange={setDriveFolderOpen}
          title={title}
          account={account}
          teamName={teamName}
          username={username}
          controller={controller}
        />
      ) : null}
      {confirmDialog}
    </>
  );
}

function MailAccountDialog({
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
  const { account, busy } = controller;
  const [values, setValues] = useState<MailAccountFormValues>(() =>
    mailAccountToForm(account, prefill),
  );
  const [replacing, setReplacing] = useState({ imap: true, smtp: true });
  const [failure, setFailure] = useState<string | null>(null);
  const sameLoginId = useId();
  // Empty outgoing username and password: the outgoing server signs in with the incoming login.
  const [ownLogin, setOwnLogin] = useState(false);
  const sameLogin = !ownLogin && values.smtp.username === "" && values.smtp.password === "";
  const setSameLogin = (same: boolean) => {
    setOwnLogin(!same);
    if (same) {
      setValues((current) => ({
        ...current,
        smtp: { ...current.smtp, username: "", password: "" },
      }));
    } else {
      setReplacing((current) => ({ ...current, smtp: true }));
    }
  };
  useResetOnOpen(open, () => {
    setOwnLogin(false);
    setValues(mailAccountToForm(account, prefill));
    setReplacing({ imap: !account, smtp: !account });
    setFailure(null);
  });

  const submit = async () => {
    if (mailAccountNeedsPasswordAgain(values, account)) {
      setReplacing((current) => ({ ...current, imap: true }));
      setFailure(labels.passwordAgain);
      return;
    }
    setFailure(null);
    const failed = await controller.save(values);
    if (failed) setFailure(failed);
    else onOpenChange(false);
  };

  const server = (kind: "imap" | "smtp") => (
    <ServerConnectionFields
      values={values[kind]}
      onChange={(patch) =>
        setValues((current) => ({
          ...current,
          [kind]: { ...current[kind], ...patch } as MailServerFormValues,
        }))
      }
      securityOptions={SECURITY_OPTIONS}
      hostLabel={labels.host}
      hostPlaceholder={kind === "imap" ? labels.imapHostPlaceholder : labels.smtpHostPlaceholder}
      portPlaceholder={String(usualMailPort(kind, values[kind].security))}
      // Outgoing with its own login: the incoming username shows until one is typed.
      usernamePlaceholder={kind === "smtp" ? values.imap.username : undefined}
      showLogin={kind === "imap" || !sameLogin}
      afterServer={
        kind === "smtp" ? (
          <FieldLabelRow layout="inline" label={labels.useIncomingLogin} htmlFor={sameLoginId}>
            <Switch id={sameLoginId} checked={sameLogin} onCheckedChange={setSameLogin} />
          </FieldLabelRow>
        ) : null
      }
      passwordStored={account !== null}
      replacingPassword={replacing[kind]}
      onReplacePassword={() => setReplacing((current) => ({ ...current, [kind]: true }))}
    />
  );

  return (
    <RecordDialog
      className="settings-mail-account__dialog"
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      footerNote={labels.testedBeforeSaving}
      failure={failure}
      busy={busy === "save"}
      saveLabel={account ? labels.save : labels.connect}
      busyLabel={account ? labels.saving : labels.connecting}
      onSave={submit}
    >
      <FieldLabelRow layout="inline" fill label={labels.name}>
        <Input
          aria-label={labels.name}
          {...NO_AUTOFILL}
          value={values.name}
          onChange={(event) => {
            const name = event.currentTarget.value;
            setValues((current) => ({ ...current, name }));
          }}
        />
      </FieldLabelRow>
      <FieldLabelRow layout="inline" fill label={labels.email}>
        <Input
          aria-label={labels.email}
          type="email"
          {...NO_AUTOFILL}
          spellCheck={false}
          value={values.email}
          onChange={(event) => {
            const email = event.currentTarget.value;
            setValues((current) => ({ ...current, email }));
          }}
        />
      </FieldLabelRow>
      <h3 className="settings-mail-account__section">{labels.incoming}</h3>
      {server("imap")}
      <h3 className="settings-mail-account__section">{labels.outgoing}</h3>
      {server("smtp")}
    </RecordDialog>
  );
}
