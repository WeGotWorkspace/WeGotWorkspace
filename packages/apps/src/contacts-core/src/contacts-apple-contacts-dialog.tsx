import { useId, useState, type FormEvent } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import { formatAppPassword } from "@/lib/api/wgw/app-passwords";
import { copyShareText } from "@/share-ui/share-path-utils";
import { Tag } from "@/tag/src/tag";
import { TwoFactorCodeField } from "@/two-factor-ui/src/two-factor-fields";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import type { ContactsUILabels } from "@/contacts-core/src/contacts-labels";
import {
  useContactsAppleContactsPassword,
  type ContactsAppleContactsPasswordLabels,
} from "@/contacts-core/src/use-contacts-apple-contacts-password";
import { useAppleContactsStatus } from "@/contacts-core/src/use-contacts-apple-contacts-status";
import "@/contacts-core/src/contacts-apple-contacts.css";

export type ContactsAppleContactsLabels = ContactsAppleContactsPasswordLabels &
  Pick<
    ContactsUILabels,
    | "appleContactsTitle"
    | "appleContactsHint"
    | "appleContactsButton"
    | "appleContactsStatusOn"
    | "appleContactsStatusOff"
    | "appleContactsDialogTitle"
    | "appleContactsDialogDescription"
    | "appleContactsPasswordLabel"
    | "appleContactsCreate"
    | "appleContactsDoneTitle"
    | "appleContactsDoneDescription"
    | "appleContactsServerLabel"
    | "appleContactsUsernameLabel"
    | "appleContactsAppPasswordLabel"
    | "appleContactsCopy"
    | "appleContactsCopied"
    | "appleContactsCopyFailed"
    | "appleContactsStepsTitle"
    | "appleContactsStep1"
    | "appleContactsStep2"
    | "appleContactsStep3"
    | "addressBookDialogDone"
    | "cancel"
  >;

export function contactsAppleContactsLabelsFrom(
  labels: ContactsUILabels,
): ContactsAppleContactsLabels {
  return {
    appleContactsTitle: labels.appleContactsTitle,
    appleContactsHint: labels.appleContactsHint,
    appleContactsButton: labels.appleContactsButton,
    appleContactsStatusOn: labels.appleContactsStatusOn,
    appleContactsStatusOff: labels.appleContactsStatusOff,
    appleContactsDialogTitle: labels.appleContactsDialogTitle,
    appleContactsDialogDescription: labels.appleContactsDialogDescription,
    appleContactsPasswordLabel: labels.appleContactsPasswordLabel,
    appleContactsPasswordRequired: labels.appleContactsPasswordRequired,
    appleContactsWrongPassword: labels.appleContactsWrongPassword,
    appleContactsCodeRequired: labels.appleContactsCodeRequired,
    appleContactsWrongCode: labels.appleContactsWrongCode,
    appleContactsThrottled: labels.appleContactsThrottled,
    appleContactsLimitReached: labels.appleContactsLimitReached,
    appleContactsOffline: labels.appleContactsOffline,
    appleContactsCreateFailed: labels.appleContactsCreateFailed,
    appleContactsCreate: labels.appleContactsCreate,
    appleContactsDoneTitle: labels.appleContactsDoneTitle,
    appleContactsDoneDescription: labels.appleContactsDoneDescription,
    appleContactsServerLabel: labels.appleContactsServerLabel,
    appleContactsUsernameLabel: labels.appleContactsUsernameLabel,
    appleContactsAppPasswordLabel: labels.appleContactsAppPasswordLabel,
    appleContactsCopy: labels.appleContactsCopy,
    appleContactsCopied: labels.appleContactsCopied,
    appleContactsCopyFailed: labels.appleContactsCopyFailed,
    appleContactsStepsTitle: labels.appleContactsStepsTitle,
    appleContactsStep1: labels.appleContactsStep1,
    appleContactsStep2: labels.appleContactsStep2,
    appleContactsStep3: labels.appleContactsStep3,
    addressBookDialogDone: labels.addressBookDialogDone,
    cancel: labels.cancel,
  };
}

type SectionProps = {
  book: { id: string; name: string };
  source: ContactsAppleContactsSource;
  labels: ContactsAppleContactsLabels;
  contentClassName?: string;
};

/** The Team address book settings row: a status tag (On when a password made for this book exists), a short line and the Set up button. */
export function ContactsAppleContactsSection({
  book,
  source,
  labels,
  contentClassName,
}: SectionProps) {
  const [open, setOpen] = useState(false);
  const { on, refresh } = useAppleContactsStatus(book.id, source);
  // A password may have been made: read the list again when the setup dialog closes.
  const close = () => {
    setOpen(false);
    refresh();
  };
  return (
    <div className="contacts-apple-contacts__section">
      <FieldLabelRow
        layout="inline"
        label={labels.appleContactsTitle}
        description={labels.appleContactsHint}
        // The status tag reads like the authenticator's in Settings → Security.
        labelAccessory={
          on === null ? undefined : (
            <Tag
              label={on ? labels.appleContactsStatusOn : labels.appleContactsStatusOff}
              tone={on ? "success" : "danger"}
              dot={on}
            />
          )
        }
      >
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          {labels.appleContactsButton}
        </Button>
      </FieldLabelRow>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent className={contentClassName}>
          <AppleContactsBody book={book} source={source} labels={labels} onClose={close} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Mounts with the dialog and goes with it, so closing forgets the password. */
function AppleContactsBody({
  book,
  source,
  labels,
  onClose,
}: SectionProps & { onClose: () => void }) {
  const password = useContactsAppleContactsPassword(book, source, labels);
  if (password.created !== null) {
    return (
      <CreatedAccount
        password={password.created}
        source={source}
        labels={labels}
        onDone={onClose}
      />
    );
  }
  const { failure, busy, secret } = password;
  const fieldError = failure?.field === "secret" ? failure.message : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void password.submit();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{labels.appleContactsDialogTitle}</DialogTitle>
        <DialogDescription>{labels.appleContactsDialogDescription(book.name)}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} noValidate>
        {password.asksCode ? (
          <TwoFactorCodeField
            layout="inline"
            value={secret}
            onChange={password.setSecret}
            disabled={busy}
            error={fieldError}
            clockHint={failure?.wrongCode}
            autoFocus
          />
        ) : (
          <PasswordField
            label={labels.appleContactsPasswordLabel}
            value={secret}
            onChange={password.setSecret}
            disabled={busy}
            error={fieldError}
          />
        )}
        {failure?.field === "form" ? (
          <p className="contacts-apple-contacts__failure" role="alert">
            {failure.message}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {labels.cancel}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {labels.appleContactsCreate}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function PasswordField({
  label,
  value,
  onChange,
  disabled,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <FieldLabelRow layout="inline" fill label={label} htmlFor={id}>
      <div className="flex w-full min-w-0 flex-col gap-1.5">
        <Input
          id={id}
          type="password"
          autoComplete="current-password"
          autoFocus
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
        {error ? (
          <p id={errorId} role="alert" className="m-0 text-[0.8rem] font-medium text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FieldLabelRow>
  );
}

/** Step 2: the three values for the new account, shown once, and what to do with them. */
function CreatedAccount({
  password,
  source,
  labels,
  onDone,
}: {
  password: string;
  source: ContactsAppleContactsSource;
  labels: ContactsAppleContactsLabels;
  onDone: () => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{labels.appleContactsDoneTitle}</DialogTitle>
        <DialogDescription>{labels.appleContactsDoneDescription}</DialogDescription>
      </DialogHeader>
      <CopyRow
        label={labels.appleContactsServerLabel}
        shown={source.serverUrl}
        copyText={source.serverUrl}
        labels={labels}
      />
      <CopyRow
        label={labels.appleContactsUsernameLabel}
        shown={source.username}
        copyText={source.username}
        labels={labels}
      />
      <CopyRow
        label={labels.appleContactsAppPasswordLabel}
        shown={formatAppPassword(password)}
        copyText={password}
        labels={labels}
      />
      <p className="contacts-apple-contacts__steps-title">{labels.appleContactsStepsTitle}</p>
      <ol className="contacts-apple-contacts__steps">
        <li>{labels.appleContactsStep1}</li>
        <li>{labels.appleContactsStep2}</li>
        <li>{labels.appleContactsStep3}</li>
      </ol>
      <DialogFooter>
        <Button type="button" variant="primary" onClick={onDone}>
          {labels.addressBookDialogDone}
        </Button>
      </DialogFooter>
    </>
  );
}

function CopyRow({
  label,
  shown,
  copyText,
  labels,
}: {
  label: string;
  shown: string;
  copyText: string;
  labels: ContactsAppleContactsLabels;
}) {
  const id = useId();
  const { showSuccess, showError } = useAppToast();
  const copy = async () => {
    if (await copyShareText(copyText)) showSuccess(labels.appleContactsCopied(label));
    else showError(labels.appleContactsCopyFailed);
  };
  return (
    <FieldLabelRow layout="inline" fill label={label} htmlFor={id}>
      <div className="two-factor-secret">
        <Input id={id} value={shown} readOnly onFocus={(event) => event.currentTarget.select()} />
        <IconButton
          type="button"
          variant="outline"
          size="md"
          icon={<Copy aria-hidden />}
          label={labels.appleContactsCopy(label)}
          onClick={() => void copy()}
        />
      </div>
    </FieldLabelRow>
  );
}
