import type { ReactNode } from "react";
import { Button } from "@/button/src/button";
import { Callout } from "@/callout/src/callout";
import { ConsentActions, ConsentPage } from "@/consent-page/src/consent-page";
import { FieldLabelRow } from "@/ui/field-label-row";

export type NativeAuthorizeConsentProps = {
  /** The app's name, as the server names it (the page title carries it). */
  app: string;
  deviceLabel: string;
  workspace: string;
  username: string;
  otherAccountHref?: string;
  onDecide?: (decision: "allow" | "deny") => void;
};

/**
 * Catalog twin of `resources/views/native/authorize.blade.php`: the page a native client opens in
 * the browser to ask for access to the person's files.
 */
export function NativeAuthorizeConsent({
  app,
  deviceLabel,
  workspace,
  username,
  otherAccountHref = "#",
  onDecide,
}: NativeAuthorizeConsentProps): ReactNode {
  return (
    <ConsentPage
      title={`Authorize ${app}?`}
      lead="This app wants access to your files."
      below={
        <p className="consent-page__aside">
          <a className="consent-link" href={otherAccountHref}>
            Use another account
          </a>
        </p>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="consent-page__summary">
          <FieldLabelRow layout="inline" label="Device">
            <span className="consent-page__value">{deviceLabel}</span>
          </FieldLabelRow>
          <FieldLabelRow layout="inline" label="Workspace">
            <span className="consent-page__value">{workspace}</span>
          </FieldLabelRow>
          <FieldLabelRow layout="inline" label="Account">
            <span className="consent-page__value">{username}</span>
          </FieldLabelRow>
        </div>
        <Callout
          className="consent-page__notice"
          severity="warning"
          title="Did you start this yourself?"
          message="Authorize it only if you just started this in the app on your own device. The device then reads and changes your files until you sign it out."
        />
        <ConsentActions>
          <Button type="button" variant="outline" label="Deny" onClick={() => onDecide?.("deny")} />
          <Button
            type="button"
            variant="primary"
            label="Authorize"
            onClick={() => onDecide?.("allow")}
          />
        </ConsentActions>
      </form>
    </ConsentPage>
  );
}

/** Catalog twin of `resources/views/native/problem.blade.php`. */
export function NativeAuthorizeProblem({ message }: { message: string }): ReactNode {
  return (
    <ConsentPage title="This app cannot be authorized">
      <p className="consent-page__problem" role="alert">
        {message}
      </p>
    </ConsentPage>
  );
}
