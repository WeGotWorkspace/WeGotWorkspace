import { useId } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import { formatAppPassword } from "@/lib/api/wgw/app-passwords";
import { copyShareText } from "@/share-ui/share-path-utils";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";
import type { ContactsAppleContactsLabels } from "@/contacts-core/src/contacts-apple-contacts-dialog";

/** The password cannot be read back (the server keeps only its hash): a fixed placeholder. */
const MASKED_PASSWORD = "••••••••••••••••";

type AccountProps = {
  source: ContactsAppleContactsSource;
  labels: ContactsAppleContactsLabels;
  onDone: () => void;
};

function Steps({ labels }: { labels: ContactsAppleContactsLabels }) {
  return (
    <>
      <p className="contacts-apple-contacts__steps-title">{labels.appleContactsStepsTitle}</p>
      <ol className="contacts-apple-contacts__steps">
        <li>{labels.appleContactsStep1}</li>
        <li>{labels.appleContactsStep2}</li>
        <li>{labels.appleContactsStep3}</li>
      </ol>
    </>
  );
}

function DoneFooter({ labels, onDone }: Pick<AccountProps, "labels" | "onDone">) {
  return (
    <DialogFooter>
      <Button type="button" variant="primary" onClick={onDone}>
        {labels.addressBookDialogDone}
      </Button>
    </DialogFooter>
  );
}

/** Step 2: the three values for the new account, shown once, and what to do with them. */
export function CreatedAccount({
  password,
  revokeFailed = false,
  source,
  labels,
  onDone,
}: AccountProps & {
  password: string;
  /** The new password works, but an old one could not be revoked. */
  revokeFailed?: boolean;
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
      {revokeFailed ? (
        <p className="contacts-apple-contacts__failure" role="alert">
          {labels.appleContactsRevokeFailed}
        </p>
      ) : null}
      <Steps labels={labels} />
      <DoneFooter labels={labels} onDone={onDone} />
    </>
  );
}

/**
 * The account of a book that already has a password: server and username to copy, the password
 * masked with Regenerate beside it (a new one replaces the old).
 */
export function MaskedAccount({
  source,
  labels,
  onDone,
  onRegenerate,
}: AccountProps & { onRegenerate: () => void }) {
  const id = useId();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{labels.appleContactsDoneTitle}</DialogTitle>
        <DialogDescription>{labels.appleContactsMaskedDescription}</DialogDescription>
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
      <FieldLabelRow layout="inline" fill label={labels.appleContactsAppPasswordLabel} htmlFor={id}>
        <div className="two-factor-secret">
          <Input id={id} value={MASKED_PASSWORD} readOnly />
          <IconButton
            type="button"
            variant="outline"
            size="md"
            icon={<RefreshCw aria-hidden />}
            label={labels.appleContactsRegenerateLabel}
            onClick={onRegenerate}
          />
        </div>
      </FieldLabelRow>
      <Steps labels={labels} />
      <DoneFooter labels={labels} onDone={onDone} />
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
