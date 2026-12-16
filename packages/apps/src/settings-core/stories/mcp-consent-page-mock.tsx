import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/button/src/button";
import { ConsentActions, ConsentPage } from "@/consent-page/src/consent-page";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { displayOriginHost } from "@/settings-core/src/display-origin-host";
import { ConsentNote } from "@/consent-page/src/consent-note";
import {
  MCP_ASSISTANT_DATA_WARNING_CONSENT_MESSAGE,
  MCP_ASSISTANT_DATA_WARNING_TITLE,
} from "@/settings-core/src/mcp-assistant-data-warning";
import { McpConsentPermissionsCard } from "@/settings-core/src/mcp-consent-permissions-card";
import type { McpConsentGroup } from "@/settings-core/src/mcp-scope-labels";

export type McpConsentPageMockProps = {
  clientOrigin: string;
  username: string;
  groups: McpConsentGroup[];
};

/**
 * Catalog mock of the Passport consent page (`mcp/authorize.blade.php`).
 * Not wired into the PWA — live grant UI stays on `/oauth/authorize`.
 *
 * Layout: the shared consent page (`@/consent-page`); permissions inside its card, Deny/Allow below.
 */
export function McpConsentPageMock({
  clientOrigin,
  username,
  groups,
}: McpConsentPageMockProps): ReactNode {
  const allIds = useMemo(
    () => groups.flatMap((group) => group.scopes.map((scope) => scope.id)),
    [groups],
  );
  const [checked, setChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(allIds.map((id) => [id, id !== "drive.share"])),
  );
  const [outcome, setOutcome] = useState<string | null>(null);

  const onApprove = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const granted = allIds.filter((id) => checked[id]);
    setOutcome(
      granted.length === 0
        ? "Allow (mock): no scopes selected."
        : `Allow (mock): ${granted.join(", ")}`,
    );
  };

  const onDeny = () => {
    setOutcome("Deny (mock): no grant.");
  };

  return (
    <ConsentPage
      wide
      title="Connect assistant"
      lead={
        <>
          Allow <span className="consent-page__origin">{displayOriginHost(clientOrigin)}</span> to
          access your workspace?
        </>
      }
      headerAccessory={
        <UserAvatar displayName={username} compact ariaLabel={`Signed in as ${username}`} />
      }
    >
      <form onSubmit={onApprove}>
        <McpConsentPermissionsCard
          framed={false}
          showWarning={false}
          afterHint={
            <ConsentNote
              title={MCP_ASSISTANT_DATA_WARNING_TITLE}
              message={MCP_ASSISTANT_DATA_WARNING_CONSENT_MESSAGE}
            />
          }
          groups={groups}
          checked={checked}
          onCheckedChange={(scopeId, value) =>
            setChecked((prev) => ({ ...prev, [scopeId]: value }))
          }
        />
        <ConsentActions>
          <Button type="button" variant="outline" label="Deny" onClick={onDeny} />
          <Button type="submit" variant="primary" label="Allow" />
        </ConsentActions>
      </form>
      {outcome ? (
        <p className="consent-page__outcome" role="status">
          {outcome}
        </p>
      ) : null}
    </ConsentPage>
  );
}
