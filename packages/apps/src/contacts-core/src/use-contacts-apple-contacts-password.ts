import { useEffect, useRef, useState } from "react";
import { isCompleteTotpCode } from "@/lib/api/wgw/auth-sign-in";
import {
  appleContactsCreateInput,
  appleContactsFailure,
  type AppleContactsFailure,
  type AppleContactsFailureLabels,
  type ContactsAppleContactsSource,
} from "@/contacts-core/src/contacts-apple-contacts";
import type { ContactsUILabels } from "@/contacts-core/src/contacts-labels";

export type ContactsAppleContactsPasswordLabels = AppleContactsFailureLabels &
  Pick<ContactsUILabels, "appleContactsPasswordRequired" | "appleContactsCodeRequired">;

export type ContactsAppleContactsPassword = {
  /** Two-factor is on: the form asks for a code. Null while the read is out (or failed once). */
  asksCode: boolean | null;
  secret: string;
  setSecret: (value: string) => void;
  /** A failure shown under the field (`field`) or as a line in the dialog (`form`). */
  failure: AppleContactsFailure | null;
  busy: boolean;
  /** The plaintext password while step 2 shows it; null before. */
  created: string | null;
  /** The new password works, but an old one could not be revoked. */
  revokeFailed: boolean;
  submit: () => Promise<void>;
};

/**
 * The create step of "Add to Apple Contacts": reads whether two-factor is on, asks for the
 * account password or a code, creates the book-scoped app password. State lives as long as
 * the dialog is open; closing it forgets the plaintext.
 */
export function useContactsAppleContactsPassword(
  book: { id: string; name: string },
  source: ContactsAppleContactsSource,
  labels: ContactsAppleContactsPasswordLabels,
  /** Passwords the new one replaces: revoked after it was made, never before. */
  replaceIds: readonly number[] = [],
): ContactsAppleContactsPassword {
  const [asksCode, setAsksCode] = useState<boolean | null>(null);
  const [secret, setSecretState] = useState("");
  const [failure, setFailure] = useState<AppleContactsFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [revokeFailed, setRevokeFailed] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    source.readTwoFactorOn().then(
      (on) => {
        if (mounted.current) setAsksCode(on);
      },
      () => undefined,
    );
    return () => {
      mounted.current = false;
    };
  }, [source]);

  const setSecret = (value: string) => {
    setSecretState(value);
    // Typing again after a wrong answer keeps the message until there is something new.
    if (value !== "") setFailure((current) => (current?.field === "secret" ? null : current));
  };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    let twoFactorOn = asksCode === true;
    try {
      // The read failed or is still out: ask again, a wrong guess would cost a try.
      twoFactorOn = asksCode ?? (await source.readTwoFactorOn());
      if (asksCode === null) setAsksCode(twoFactorOn);
      if (twoFactorOn ? !isCompleteTotpCode(secret) : secret === "") {
        setFailure({
          field: "secret",
          message: twoFactorOn
            ? labels.appleContactsCodeRequired
            : labels.appleContactsPasswordRequired,
          wrongCode: false,
        });
        return;
      }
      const result = await source.createAppPassword(
        appleContactsCreateInput(book, secret, twoFactorOn),
      );
      // Neither the account password nor the code is needed any more.
      setSecretState("");
      setFailure(null);
      setCreated(result.password);
      // Only revoke once the new password is on screen; a closed dialog never showed it.
      if (!mounted.current) return;
      try {
        for (const id of replaceIds) await source.revokeAppPassword(id);
      } catch {
        setRevokeFailed(true);
      }
    } catch (error) {
      setFailure(appleContactsFailure(error, twoFactorOn, labels));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return { asksCode, secret, setSecret, failure, busy, created, revokeFailed, submit };
}
