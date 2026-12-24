import { useState, type FormEvent } from "react";
import { AuthenticationPage } from "@/authentication-page/src/authentication-page";
import { Button } from "@/button/src/button";
import {
  GuestAuthError,
  guestTokenFromHash,
  liveGuestAuthOperations,
  type GuestAuthFailure,
  type GuestAuthOperations,
} from "@/lib/api/wgw/guest-auth";
import { guestLandingHref } from "@/login-core/src/guest-landing-href";
import {
  liveGuestExistingSession,
  useGuestExistingSession,
  type GuestExistingSession,
} from "@/login-core/src/use-guest-existing-session";
import { guestLabels as labels } from "@/login-core/src/guest-labels";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";

/** Max length of a guest's display name (spec 2840, Identity). */
const DISPLAY_NAME_MAX = 64;

type Phase =
  | { kind: "open" }
  | { kind: "name" }
  | { kind: "ended"; reason: Exclude<GuestAuthFailure, "name_required"> | "incomplete" };

export type GuestInvitationScreenProps = {
  /** The link's fragment; the page reads `#token=…` from it. */
  hash?: string;
  operations?: GuestAuthOperations;
  /** Where to go once signed in; a full load, so the app starts as the guest. */
  onSignedIn?: (href: string) => void;
  /** The session already open in this browser, if any. */
  session?: GuestExistingSession;
};

function failureOf(cause: unknown): GuestAuthFailure {
  return cause instanceof GuestAuthError ? cause.reason : "failed";
}

/**
 * The page an invitation email opens (`/guest/invitation#token=…`). Nothing happens until the
 * guest presses Open: mail scanners that load links (and run their scripts) must never spend
 * the single-use token. A returning guest then lands on the shared item; a first-time guest
 * first picks the name others will see.
 */
export function GuestInvitationScreen({
  hash = typeof window === "undefined" ? "" : window.location.hash,
  operations = liveGuestAuthOperations,
  onSignedIn = (href) => window.location.replace(href),
  session = liveGuestExistingSession,
}: GuestInvitationScreenProps) {
  const token = guestTokenFromHash(hash);
  const existing = useGuestExistingSession(session);
  const [phase, setPhase] = useState<Phase>(() =>
    token ? { kind: "open" } : { kind: "ended", reason: "incomplete" },
  );
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const accept = async (displayName?: string) => {
    if (!token) return;
    try {
      const { sharePath } = await operations.acceptInvitation(token, displayName);
      onSignedIn(guestLandingHref(sharePath));
    } catch (cause) {
      const reason = failureOf(cause);
      if (reason === "name_required") {
        setPhase({ kind: "name" });
      } else if (reason === "throttled" || reason === "failed") {
        // The token was not spent: the guest can try again from the same step.
        setError(reason === "throttled" ? labels.throttled : labels.failed);
      } else {
        setPhase({ kind: "ended", reason });
      }
    }
  };

  const submitName = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(labels.nameRequired);
      return;
    }
    setError("");
    setSubmitting(true);
    await accept(trimmed);
    setSubmitting(false);
  };

  if (phase.kind === "open") {
    const open = async () => {
      setError("");
      setSubmitting(true);
      await accept();
      setSubmitting(false);
    };
    return (
      <AuthenticationPage title={labels.acceptTitle}>
        {error ? (
          <p className="login-screen__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="login-screen__form">
          <p className="login-screen__hint">
            {existing.signedIn ? existing.notice : labels.openLead}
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
                    ? labels.acceptingAction
                    : labels.openAction
              }
              variant="primary"
              size="xl"
              pill
              disabled={submitting || existing.signingOut}
              className="login-screen__submit"
              onClick={() => void (existing.signedIn ? existing.signOut() : open())}
            />
          </div>
          <p className="login-screen__hint">{labels.noAccountHint}</p>
        </div>
      </AuthenticationPage>
    );
  }

  if (phase.kind === "ended") {
    const copy = {
      expired: [labels.expiredTitle, labels.expiredBody],
      dormant: [labels.dormantTitle, labels.dormantBody],
      existing_account: [labels.existingAccountTitle, labels.existingAccountBody],
      invalid: [labels.invalidTitle, labels.invalidBody],
      incomplete: [labels.incompleteTitle, labels.incompleteBody],
      throttled: [labels.acceptTitle, labels.throttled],
      failed: [labels.acceptTitle, labels.failed],
    }[phase.reason];
    return (
      <AuthenticationPage title={copy[0]}>
        <div className="login-screen__success">
          <p>{copy[1]}</p>
          {phase.reason === "invalid" ||
          phase.reason === "incomplete" ||
          phase.reason === "existing_account" ? (
            <p className="login-screen__hint">
              <a href="/guest/sign-in">{labels.signInWithEmail}</a>
            </p>
          ) : null}
        </div>
      </AuthenticationPage>
    );
  }

  return (
    <AuthenticationPage title={labels.acceptTitle}>
      {error ? (
        <p className="login-screen__error" role="alert">
          {error}
        </p>
      ) : null}
      <form className="login-screen__form" onSubmit={(event) => void submitName(event)}>
        <p className="login-screen__hint">{labels.nameLead}</p>
        <FieldLabelRow htmlFor="guest-display-name" label={labels.nameLabel}>
          <Input
            id="guest-display-name"
            name="name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="name"
            placeholder={labels.namePlaceholder}
            maxLength={DISPLAY_NAME_MAX}
            required
            autoFocus
            disabled={submitting}
          />
        </FieldLabelRow>
        <div className="login-screen__actions">
          <Button
            type="submit"
            label={submitting ? labels.acceptingAction : labels.acceptAction}
            variant="primary"
            size="xl"
            pill
            disabled={submitting}
            className="login-screen__submit"
          />
        </div>
        <p className="login-screen__hint">{labels.noAccountHint}</p>
      </form>
    </AuthenticationPage>
  );
}
