import { useState, type FormEvent, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/button/src/button";
import { ConsentActions, ConsentPage } from "@/consent-page/src/consent-page";
import { displayOriginHost } from "@/settings-core/src/display-origin-host";
import { McpConsentAccessList } from "@/settings-core/src/mcp-consent-access-list";
import {
  mcpClampAccessLevel,
  mcpDefaultAccessLevel,
  mcpScopeIdsForAccess,
  type McpAccessLevel,
  type McpConsentGroup,
} from "@/settings-core/src/mcp-scope-labels";
import { UserAvatar } from "@/user-avatar/src/user-avatar";

export const MCP_CONSENT_LEAD =
  "This app wants access to your workspace. What you allow is sent to the assistant’s model; you can revoke it in Settings → Connected assistants.";

export type McpConsentPageMockProps = {
  clientOrigin: string;
  username: string;
  groups: McpConsentGroup[];
};

/**
 * Catalog mock of the Passport consent page (`mcp/authorize.blade.php`).
 * Not wired into the PWA — live grant UI stays on `/oauth/authorize`.
 *
 * Layout: the shared consent page (`@/consent-page`): who asks and who is signed in, the
 * serif title, one quiet row per app with an access dropdown, the data note, Deny / Allow.
 */
export function McpConsentPageMock({
  clientOrigin,
  username,
  groups,
}: McpConsentPageMockProps): ReactNode {
  const host = displayOriginHost(clientOrigin);
  const [levels, setLevels] = useState<Record<string, McpAccessLevel>>(() =>
    Object.fromEntries(groups.map((group) => [group.label, mcpDefaultAccessLevel(group)])),
  );
  const [outcome, setOutcome] = useState<string | null>(null);

  const onApprove = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const granted = groups.flatMap((group) =>
      mcpScopeIdsForAccess(group, levels[group.label] ?? "none"),
    );
    setOutcome(
      granted.length === 0
        ? "Allow (mock): no scopes selected."
        : `Allow (mock): ${granted.join(", ")}`,
    );
  };

  return (
    <ConsentPage
      wide
      title={`Connect ${host}`}
      lead={MCP_CONSENT_LEAD}
      topBar={
        <>
          <span className="consent-page__client">
            <span className="consent-page__client-mark" aria-hidden>
              <Sparkles className="size-3.5" />
            </span>
            {host}
          </span>
          <span className="consent-page__chip" role="img" aria-label={`Signed in as ${username}`}>
            <UserAvatar displayName={username} size="xs" compact />
            {username}
          </span>
        </>
      }
    >
      <form onSubmit={onApprove}>
        <div className="consent-page__access">
          <McpConsentAccessList
            groups={groups}
            levels={levels}
            onLevelChange={(label, level) => setLevels((prev) => ({ ...prev, [label]: level }))}
            onSetAll={(level) =>
              setLevels(
                Object.fromEntries(
                  groups.map((group) => [group.label, mcpClampAccessLevel(group, level)]),
                ),
              )
            }
          />
        </div>
        <ConsentActions>
          <Button
            type="button"
            variant="outline"
            label="Deny"
            onClick={() => setOutcome("Deny (mock): no grant.")}
          />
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
