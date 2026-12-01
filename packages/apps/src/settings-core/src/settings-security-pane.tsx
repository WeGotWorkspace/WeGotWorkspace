import { useEffect, useId } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import { formatAppPassword, type AppPasswordOperations } from "@/lib/api/wgw/app-passwords";
import { projectsStore, useProjects, type ProjectsStore } from "@/lib/projects/projects-store";
import type { ProjectTeam } from "@/lib/api/wgw/projects";
import { copyShareText } from "@/share-ui/share-path-utils";
import {
  AppPasswordScopeIcons,
  AppPasswordsTable,
} from "@/settings-core/src/settings-app-passwords-table";
import {
  appPasswordLabels as labels,
  appPasswordScopeLabel,
} from "@/settings-core/src/settings-app-passwords-labels";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { SettingsTwoFactorSection } from "@/settings-core/src/settings-two-factor-section";
import {
  useSettingsTwoFactor,
  type SettingsTwoFactorOptions,
} from "@/settings-core/src/use-settings-two-factor";
import {
  APP_PASSWORD_SCOPE_CHOICES,
  APP_PASSWORD_TEAM_ALL,
  useSettingsAppPasswords,
  type AppPasswordScopeChoice,
  type SettingsAppPasswordsController,
} from "@/settings-core/src/use-settings-app-passwords";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { TwoFactorCodeField } from "@/two-factor-ui/src/two-factor-fields";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Form } from "@/ui/form";
import { FormTextField } from "@/ui/form-text-field";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import "./settings-security-pane.css";

/**
 * Settings → Security: two-factor sign-in (#2275), then app passwords for calendar and
 * contacts apps (#2272). Each app password is made for one app, shown once, and can be
 * removed on its own or all at once.
 */
export function SettingsSecurityPane({
  operations,
  twoFactor,
  projects,
}: {
  /** Stories and tests; the app uses the live REST resource (mock without an API). */
  operations?: AppPasswordOperations;
  twoFactor?: SettingsTwoFactorOptions;
  /** The Teams the Team field offers; the shared Projects store when left out. */
  projects?: ProjectsStore;
}) {
  const twoFactorController = useSettingsTwoFactor(twoFactor);
  const controller = useSettingsAppPasswords(operations, twoFactorController.state.enabled);
  const ready = controller.phase === "ready";
  // The person's Teams come from the shared Projects store (as in Teams & Projects); read when
  // the create dialog opens.
  const teamStore = projects ?? projectsStore();
  const { teams } = useProjects(teamStore);
  const { createOpen } = controller;
  useEffect(() => {
    if (createOpen) void teamStore.load();
  }, [createOpen, teamStore]);
  return (
    <div className="settings-security-pane">
      <SettingsTwoFactorSection
        controller={twoFactorController}
        onMakeAppPassword={controller.openCreate}
      />
      <SettingsPaneCard
        title={labels.title}
        action={
          ready && controller.rows.length > 0 ? (
            <span className="settings-security-pane__actions">
              <Button
                type="button"
                variant="ghost"
                aria-label={labels.newButton}
                onClick={controller.openCreate}
              >
                {labels.createShort}
              </Button>
            </span>
          ) : null
        }
      >
        <p className="workspace-page-section__lead">{labels.lead}</p>
        <AppPasswordsBody controller={controller} />
      </SettingsPaneCard>
      <CreateAppPasswordDialog controller={controller} teams={teams} />
      <RemoveAppPasswordDialog controller={controller} />
    </div>
  );
}

function AppPasswordsBody({ controller }: { controller: SettingsAppPasswordsController }) {
  const { phase, rows } = controller;
  if (phase === "loading" || phase === "offline") {
    return (
      <p className="settings-security-pane__note" role="status">
        {phase === "loading" ? labels.loading : labels.offline}
      </p>
    );
  }
  if (phase === "error") {
    return (
      <div className="settings-security-pane__failure" role="alert">
        <p className="settings-security-pane__note">{labels.loadFailed}</p>
        <Button type="button" variant="outline" onClick={controller.retry}>
          {labels.retry}
        </Button>
      </div>
    );
  }
  if (rows.length === 0) {
    // Nothing to list: the create button takes the place of the empty note.
    return (
      <div className="mt-3">
        <Button type="button" variant="outline" className="-ms-3" onClick={controller.openCreate}>
          {labels.newButton}
        </Button>
      </div>
    );
  }
  return <AppPasswordsTable rows={rows} onRevoke={(row) => controller.askRemove(row)} />;
}

function CreateAppPasswordDialog({
  controller,
  teams,
}: {
  controller: SettingsAppPasswordsController;
  teams: readonly ProjectTeam[];
}) {
  const { form, createOpen, closeCreate, submitCreate, created, asksCode } = controller;
  const busy = form.formState.isSubmitting;
  const code = form.watch("code");
  const codeError = form.formState.errors.code?.message;
  return (
    <Dialog open={createOpen} onOpenChange={(open) => !open && !busy && closeCreate()}>
      <DialogContent>
        {created ? (
          <CreatedAppPassword password={created} onDone={closeCreate} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{labels.createTitle}</DialogTitle>
              <DialogDescription>{labels.createDescription}</DialogDescription>
            </DialogHeader>
            <Form {...form}>
              <form onSubmit={submitCreate} noValidate>
                <FormTextField
                  layout="inline"
                  name="name"
                  label={labels.nameLabel}
                  placeholder={labels.namePlaceholder}
                  autoComplete="off"
                  autoFocus
                />
                <ScopeField
                  value={form.watch("scope")}
                  onChange={(value) => {
                    form.setValue("scope", value);
                    // Only Contacts can be limited to a Team.
                    if (value !== "carddav") form.setValue("team", APP_PASSWORD_TEAM_ALL);
                  }}
                  disabled={busy}
                />
                <TeamField
                  value={form.watch("team")}
                  onChange={(value) => form.setValue("team", value)}
                  disabled={busy || form.watch("scope") !== "carddav"}
                  teams={teams}
                />
                {asksCode ? (
                  <TwoFactorCodeField
                    layout="inline"
                    value={code}
                    onChange={(value) => {
                      form.setValue("code", value);
                      // Emptying the boxes after a wrong code keeps the message.
                      if (value !== "") form.clearErrors("code");
                    }}
                    disabled={busy}
                    error={codeError}
                    clockHint={controller.wrongCode}
                  />
                ) : (
                  <FormTextField
                    layout="inline"
                    name="currentPassword"
                    label={labels.currentPasswordLabel}
                    variant="password"
                    autoComplete="current-password"
                  />
                )}
                <DialogFooter>
                  <Button type="button" variant="outline" disabled={busy} onClick={closeCreate}>
                    {labels.cancel}
                  </Button>
                  <Button type="submit" variant="primary" disabled={busy}>
                    {labels.create}
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TeamField({
  value,
  onChange,
  disabled,
  teams,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  teams: readonly ProjectTeam[];
}) {
  const id = useId();
  return (
    <FieldLabelRow
      layout="inline"
      fill
      label={labels.teamLabel}
      description={labels.teamDescription}
      htmlFor={id}
    >
      <Select
        value={disabled ? APP_PASSWORD_TEAM_ALL : value}
        disabled={disabled}
        onValueChange={onChange}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={APP_PASSWORD_TEAM_ALL}>{labels.teamAll}</SelectItem>
          <SelectItem value="default">{labels.teamPersonal}</SelectItem>
          {/* Team address book ids are `group-{slug}`, as the web app and the API name them. */}
          {teams.map((team) => (
            <SelectItem key={team.slug} value={`group-${team.slug}`}>
              {team.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldLabelRow>
  );
}

function ScopeField({
  value,
  onChange,
  disabled,
}: {
  value: AppPasswordScopeChoice;
  onChange: (value: AppPasswordScopeChoice) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <FieldLabelRow
      layout="inline"
      fill
      label={labels.scopeLabel}
      description={labels.scopeDescription}
      htmlFor={id}
    >
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          const choice = APP_PASSWORD_SCOPE_CHOICES.find((option) => option === next);
          if (choice) onChange(choice);
        }}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {APP_PASSWORD_SCOPE_CHOICES.map((choice) => (
            <SelectItem key={choice} value={choice}>
              <span className="settings-app-passwords__access">
                <AppPasswordScopeIcons service={choice} />
                {appPasswordScopeLabel(choice)}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldLabelRow>
  );
}

/** The plaintext, once: grouped in fours to read and type, copied without the spaces. */
function CreatedAppPassword({ password, onDone }: { password: string; onDone: () => void }) {
  const fieldId = useId();
  const { showSuccess, showError } = useAppToast();
  const copy = async () => {
    if (await copyShareText(password)) showSuccess(labels.copied);
    else showError(labels.copyFailed);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{labels.createdTitle}</DialogTitle>
        <DialogDescription>{labels.createdDescription}</DialogDescription>
      </DialogHeader>
      <FieldLabelRow layout="inline" fill label={labels.createdLabel} htmlFor={fieldId}>
        <div className="settings-security-pane__secret-row">
          <Input
            id={fieldId}
            className="settings-security-pane__secret"
            value={formatAppPassword(password)}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
          />
          <IconButton
            type="button"
            variant="outline"
            size="md"
            icon={<Copy aria-hidden />}
            label={labels.copy}
            onClick={() => void copy()}
          />
        </div>
      </FieldLabelRow>
      <DialogFooter>
        <Button type="button" variant="primary" onClick={onDone}>
          {labels.done}
        </Button>
      </DialogFooter>
    </>
  );
}

function RemoveAppPasswordDialog({ controller }: { controller: SettingsAppPasswordsController }) {
  const { removal, askRemove, confirmRemove, removing } = controller;
  const name = removal?.name ?? "";
  return (
    <AlertDialog
      open={removal !== null}
      onOpenChange={(open) => !open && !removing && askRemove(null)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.removeTitle(name)}</AlertDialogTitle>
          <AlertDialogDescription>{labels.removeDescription}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" disabled={removing}>
              {labels.cancel}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant="destructive"
              disabled={removing}
              onClick={(event) => {
                event.preventDefault();
                void confirmRemove();
              }}
            >
              {labels.removeConfirm}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
