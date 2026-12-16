import type { ReactNode } from "react";
import { Card } from "@/card/src/card";
import { cn } from "@/lib/utils";
import { WorkspaceShellHeader } from "@/workspace-shell/src/workspace-shell-header";
import "@/authentication-page/src/login-screen.css";
import "./consent-page.css";

export type ConsentPageProps = {
  title: ReactNode;
  lead?: ReactNode;
  /** Top-end of the card header (the signed-in avatar on the assistant page). */
  headerAccessory?: ReactNode;
  /** Longer content (the permission list) gets the wider column. */
  wide?: boolean;
  /** Quiet content under the card (the "Use another account" link). */
  below?: ReactNode;
  children?: ReactNode;
};

/**
 * Chrome shared by the standalone OAuth pages the server renders (native sign-in, assistant
 * consent): the login shell, the suite lockup, one card. The Blade views `resources/views/consent/*`
 * mirror this markup and `consent-page.css`; change both together.
 */
export function ConsentPage({
  title,
  lead,
  headerAccessory,
  wide = false,
  below,
  children,
}: ConsentPageProps) {
  return (
    <main className="login-screen consent-page min-h-screen">
      <WorkspaceShellHeader brandLockup />
      <div className="consent-page__body">
        <div className={cn("consent-page__column", wide && "consent-page__column--wide")}>
          <Card className="consent-page__card">
            <header className="consent-page__header">
              {headerAccessory ? (
                <div className="consent-page__header-accessory">{headerAccessory}</div>
              ) : null}
              <h1 className="consent-page__title">{title}</h1>
              {lead ? <p className="consent-page__lead">{lead}</p> : null}
            </header>
            {children}
          </Card>
          {below}
        </div>
      </div>
    </main>
  );
}

/** Deny / Allow row: outline Deny, primary Allow, equal width. */
export function ConsentActions({ children }: { children: ReactNode }) {
  return <div className="consent-page__actions">{children}</div>;
}
