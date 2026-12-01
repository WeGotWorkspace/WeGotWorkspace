import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/button/src/button";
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
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import type { ContactsUILabels } from "@/contacts-core/src/contacts-labels";
import {
  useContactsAppleContactsPassword,
  type ContactsAppleContactsPasswordLabels,
} from "@/contacts-core/src/use-contacts-apple-contacts-password";
import { CreatedAccount, MaskedAccount } from "@/contacts-core/src/contacts-apple-contacts-account";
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
    | "appleContactsMaskedDescription"
    | "appleContactsRegenerate"
    | "appleContactsRegenerateLabel"
    | "appleContactsRegenerateTitle"
    | "appleContactsRegenerateDescription"
    | "appleContactsRevokeFailed"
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
    appleContactsMaskedDescription: labels.appleContactsMaskedDescription,
    appleContactsRegenerate: labels.appleContactsRegenerate,
    appleContactsRegenerateLabel: labels.appleContactsRegenerateLabel,
    appleContactsRegenerateTitle: labels.appleContactsRegenerateTitle,
    appleContactsRegenerateDescription: labels.appleContactsRegenerateDescription,
    appleContactsRevokeFailed: labels.appleContactsRevokeFailed,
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
  // The body reports a request in flight: closing then would drop the one-time password.
  const [busy, setBusy] = useState(false);
  const { on, ownIds, refresh } = useAppleContactsStatus(book.id, source);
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
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : !busy && close())}>
        <DialogContent className={contentClassName}>
          <AppleContactsBody
            book={book}
            source={source}
            labels={labels}
            onClose={close}
            onBusyChange={setBusy}
            // Opened while a password exists: show the account first; unknown counts as none.
            startMasked={on === true}
            ownIds={ownIds}
          />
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
  onBusyChange,
  startMasked,
  ownIds,
}: SectionProps & {
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  startMasked: boolean;
  ownIds: readonly number[];
}) {
  const [masked, setMasked] = useState(startMasked);
  const [confirming, setConfirming] = useState(false);
  // Regenerating replaces the passwords this dialog made, once the new one exists.
  const [replacing, setReplacing] = useState(false);
  const proceed = useRef(false);
  const password = useContactsAppleContactsPassword(book, source, labels, replacing ? ownIds : []);
  const { busy: requestBusy } = password;
  useEffect(() => {
    onBusyChange(requestBusy);
    return () => onBusyChange(false);
  }, [requestBusy, onBusyChange]);
  if (password.created !== null) {
    return (
      <CreatedAccount
        password={password.created}
        revokeFailed={password.revokeFailed}
        source={source}
        labels={labels}
        onDone={onClose}
      />
    );
  }
  if (masked) {
    return (
      <>
        <MaskedAccount
          source={source}
          labels={labels}
          onDone={onClose}
          onRegenerate={() => setConfirming(true)}
        />
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent
            onCloseAutoFocus={(event) => {
              // Confirmed: the password form takes over once the confirm has closed, so its
              // field can take focus.
              if (!proceed.current) return;
              proceed.current = false;
              event.preventDefault();
              setReplacing(true);
              setMasked(false);
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{labels.appleContactsRegenerateTitle}</AlertDialogTitle>
              <AlertDialogDescription>
                {labels.appleContactsRegenerateDescription}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  proceed.current = true;
                  setConfirming(false);
                }}
              >
                {labels.appleContactsRegenerate}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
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
