import { useState, type FormEvent } from "react";
import { AuthenticationPage } from "@/authentication-page/src/authentication-page";
import { Button } from "@/button/src/button";
import { EXTERNAL_HOME_PATH } from "@/lib/api/wgw/external-account";
import {
  GuestAuthError,
  guestTokenFromHash,
  liveGuestAuthOperations,
  type GuestAuthOperations,
} from "@/lib/api/wgw/guest-auth";
import {
  liveGuestExistingSession,
  useGuestExistingSession,
  type GuestExistingSession,
} from "@/login-core/src/use-guest-existing-session";
import { guestLabels as labels } from "@/login-core/src/guest-labels";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";

type Phase = "email" | "sent" | "link" | "link-invalid";

export type GuestSignInScreenProps = {
  /** The link's fragment; `#token=…` signs in with an emailed link. */
  hash?: string;
  operations?: GuestAuthOperations;
  /** Where to go once signed in; a full load, so the app starts as the guest. */
  onSignedIn?: (href: string) => void;
  /** The session already open in this browser, if any. */
  session?: GuestExistingSession;
};

/**
 * Sign-in for people from outside (`/guest/sign-in`). They have no password: they ask for a
 * link sent to the invited address, and the link (`#token=…`) signs them in once, when they
 * press Sign in (never on load: mail scanners that open links must not spend it). The answer
 * to a request is the same whether or not the address was invited.
 */
export function GuestSignInScreen({
  hash = typeof window === "undefined" ? "" : window.location.hash,
  operations = liveGuestAuthOperations,
  onSignedIn = (href) => window.location.replace(href),
  session = liveGuestExistingSession,
}: GuestSignInScreenProps) {
  const token = guestTokenFromHash(hash);
  const existing = useGuestExistingSession(session);
  const [phase, setPhase] = useState<Phase>(token ? "link" : "email");
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const signIn = async () => {
    if (!token) return;
    setError("");
    setSubmitting(true);
    try {
      await operations.signInWithLink(token);
      onSignedIn(EXTERNAL_HOME_PATH);
    } catch (cause) {
      if (cause instanceof GuestAuthError && cause.reason === "throttled") {
        setError(labels.throttled);
      } else {
        setPhase("link-invalid");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setError(labels.emailRequired);
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      await operations.requestSignInLink(trimmed);
      setSentTo(trimmed);
      setPhase("sent");
    } catch (cause) {
      const throttled = cause instanceof GuestAuthError && cause.reason === "throttled";
      setError(throttled ? labels.throttled : labels.failed);
    } finally {
      setSubmitting(false);
    }
  };

  if (phase === "link") {
    return (
      <AuthenticationPage title={labels.signInTitle}>
        {error ? (
          <p className="login-screen__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="login-screen__form">
          <p className="login-screen__hint">
            {existing.signedIn ? labels.signedInAs(existing.who) : labels.signInLinkLead}
          </p>
          <div className="login-screen__actions">
            <Button
              type="button"
              label={
                existing.signedIn
                  ? existing.signingOut
                    ? labels.signingOutAction
                    : labels.signOutAction
                  : submitting
                    ? labels.signingInAction
                    : labels.signInAction
              }
              variant="primary"
              size="xl"
              pill
              disabled={submitting || existing.signingOut}
              className="login-screen__submit"
              onClick={() => void (existing.signedIn ? existing.signOut() : signIn())}
            />
          </div>
        </div>
      </AuthenticationPage>
    );
  }

  if (phase === "sent") {
    return (
      <AuthenticationPage title={labels.signInTitle}>
        <div className="login-screen__success" role="status">
          <p>{labels.linkSent(sentTo)}</p>
          <p className="login-screen__hint">{labels.noMailHint}</p>
        </div>
      </AuthenticationPage>
    );
  }

  return (
    <AuthenticationPage
      title={phase === "link-invalid" ? labels.linkInvalidTitle : labels.signInTitle}
    >
      {error ? (
        <p className="login-screen__error" role="alert">
          {error}
        </p>
      ) : null}
      <form className="login-screen__form" onSubmit={(event) => void submit(event)}>
        <p className="login-screen__hint">
          {phase === "link-invalid" ? labels.linkInvalidBody : labels.signInLead}
        </p>
        <FieldLabelRow htmlFor="guest-email" label={labels.emailLabel}>
          <Input
            id="guest-email"
            name="email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            placeholder={labels.emailPlaceholder}
            required
            disabled={submitting}
          />
        </FieldLabelRow>
        <div className="login-screen__actions">
          <Button
            type="submit"
            label={
              submitting
                ? labels.sendingLink
                : phase === "link-invalid"
                  ? labels.askNewLink
                  : labels.sendLink
            }
            variant="primary"
            size="xl"
            pill
            disabled={submitting}
            className="login-screen__submit"
          />
        </div>
        <p className="login-screen__hint">
          <a href="/login">{labels.memberSignIn}</a>
        </p>
      </form>
    </AuthenticationPage>
  );
}
