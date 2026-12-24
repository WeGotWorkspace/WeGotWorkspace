import { useState } from "react";
import { Button, buttonVariants } from "@/button/src/button";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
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
import { cn } from "@/lib/utils";
import { buildMcpEndpointUrl } from "@/lib/mcp-endpoint";
import type { SettingsMcpGrant } from "@/lib/models/settings-types";
import { McpConsentAccessList } from "@/settings-core/src/mcp-consent-access-list";
import { McpEndpointUrlRow } from "@/settings-core/src/mcp-endpoint-url-row";
import {
  connectionStatus,
  groupMcpGrants,
  groupMetaParts,
  groupScopes,
  userAgentLabel,
  type McpAssistantGroup,
} from "@/settings-core/src/mcp-grant-display";
import {
  filterMcpConsentGroupsToGranted,
  mcpAccessLevelsFor,
  mcpConsentCatalogScopeIds,
  mcpConsentGroupsFor,
  type McpAccessLevel,
  type McpConsentGroup,
} from "@/settings-core/src/mcp-scope-labels";
import { MCP_SHARE_ACTIVITY_LIMIT, ShareActivity } from "@/settings-core/src/mcp-share-activity";
import type { SettingsMcpGrantsState } from "@/settings-core/src/use-settings-mcp-grants";

export const MCP_CONNECT_GUIDE_HREF =
  "https://github.com/WeGotWorkspace/WeGotWorkspace/blob/main/docs/mcp-connect.md";

export type SettingsAssistantsPaneProps = {
  assistants: SettingsMcpGrantsState;
  /** Override for Storybook. Live defaults to current origin + `/mcp`. */
  mcpEndpointUrl?: string;
  /** Override for tests and Storybook: "now" for the relative times. */
  now?: Date;
};

/** What the user confirms: one connection, or every connection of an assistant. */
type PendingRevoke = { group: McpAssistantGroup; connections: SettingsMcpGrant[] };

/**
 * Settings → Connected assistants: the connection URL, then a section per assistant
 * product (DCR registers a new client per connection, so they are grouped): its name,
 * source and dates, what it may reach per app, and its sessions, one per connection.
 */
export function SettingsAssistantsPane({
  assistants,
  mcpEndpointUrl,
  now,
}: SettingsAssistantsPaneProps) {
  const { grants, loading, revokingId, error, revokeAll } = assistants;
  // Kept after closing, so the dialog's text stays put while it fades out.
  const [pending, setPending] = useState<PendingRevoke | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const endpointUrl = mcpEndpointUrl ?? buildMcpEndpointUrl();
  const groups = groupMcpGrants(grants);
  const isEmpty = !loading && grants.length === 0;
  const isConnected = grants.length > 0;
  const revokingAll = pending !== null && pending.connections.length > 1;

  return (
    <div
      className={cn(
        "settings-assistants-pane",
        "settings-connected-assistants-pane",
        isEmpty && "settings-connected-assistants-pane--empty",
        isConnected && "settings-connected-assistants-pane--connected",
      )}
    >
      <McpEndpointUrlRow url={endpointUrl} inputId="settings-mcp-endpoint" />
      {error ? (
        <p className="settings-assistants-pane__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && grants.length === 0 ? (
        <p className="settings-assistants-pane__empty">Loading connected assistants…</p>
      ) : null}
      {isEmpty ? (
        <SettingsPaneCard title="No assistants connected">
          <p className="settings-assistants-pane__empty">
            Connect Claude, ChatGPT, or Mistral using this instance as a custom MCP connector. You
            will sign in again on the instance. See the{" "}
            <a href={MCP_CONNECT_GUIDE_HREF} target="_blank" rel="noreferrer">
              connect guide
            </a>
            .
          </p>
        </SettingsPaneCard>
      ) : null}
      {isConnected ? (
        <div className="settings-assistants-pane__grants">
          {groups.map((group) => (
            <AssistantSection
              key={group.key}
              group={group}
              now={now ?? new Date()}
              revokingId={revokingId}
              onRevoke={(connections) => {
                setPending({ group, connections });
                setConfirmOpen(true);
              }}
            />
          ))}
        </div>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {revokingAll
                ? `Revoke all ${pending?.group.name} sessions?`
                : `Revoke ${pending?.group.name ?? "this assistant"} on ${sessionDevice(pending?.connections[0])}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {revokingAll
                ? `All ${pending?.connections.length} sessions lose access immediately. You can connect again later.`
                : "This session loses access immediately. You can connect again later."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                if (pending) {
                  void revokeAll(pending.connections.map((grant) => grant.clientId));
                }
                setConfirmOpen(false);
              }}
            >
              Revoke access
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The legacy "docs" id also authorizes Notes (read and write). */
function withLegacyNotes(scopes: string[]): string[] {
  return scopes.includes("docs") ? [...scopes, "notes.read", "notes.write"] : scopes;
}

/** Per app, the most the granted scopes reach, as the consent page's levels. */
function grantedAccess(scopes: string[]): {
  groups: McpConsentGroup[];
  levels: Record<string, McpAccessLevel>;
} {
  const granted = withLegacyNotes(scopes);
  const groups = filterMcpConsentGroupsToGranted(
    mcpConsentGroupsFor([...mcpConsentCatalogScopeIds(), ...granted]),
    granted,
  );
  const levels: Record<string, McpAccessLevel> = {};
  for (const group of groups) {
    levels[group.label] = mcpAccessLevelsFor(group).at(-1) ?? "none";
  }
  return { groups, levels };
}

function AssistantSection({
  group,
  now,
  revokingId,
  onRevoke,
}: {
  group: McpAssistantGroup;
  now: Date;
  revokingId: string | null;
  onRevoke: (connections: SettingsMcpGrant[]) => void;
}) {
  const { connections } = group;
  const access = grantedAccess(groupScopes(group));
  const shareCalls = connections
    .flatMap((grant) => grant.shareCalls)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MCP_SHARE_ACTIVITY_LIMIT);
  const busy = connections.some((grant) => grant.clientId === revokingId);

  return (
    <article className="settings-assistants-pane__grant">
      <header className="settings-assistants-pane__grant-header">
        <div className="settings-assistants-pane__grant-identity">
          <h2 className="settings-assistants-pane__grant-name">{group.name}</h2>
          <p className="settings-assistants-pane__grant-origin">
            {groupMetaParts(group, now).join(" · ")}
          </p>
        </div>
        <Button
          className="settings-assistants-pane__grant-revoke"
          variant="ghost"
          label="Revoke all"
          aria-label={`Revoke all ${group.name} sessions`}
          disabled={busy}
          onClick={() => onRevoke(connections)}
        />
      </header>
      {access.groups.length > 0 ? (
        <McpConsentAccessList readOnly groups={access.groups} levels={access.levels} />
      ) : null}
      <section className="settings-assistants-pane__sessions" aria-label="Sessions">
        <span className="settings-assistants-pane__sessions-title" aria-hidden>
          Sessions
        </span>
        {connections.map((grant) => (
          <SessionRow
            key={grant.clientId}
            grant={grant}
            name={group.name}
            now={now}
            disabled={grant.clientId === revokingId}
            onRevoke={() => onRevoke([grant])}
          />
        ))}
      </section>
      <ShareActivity calls={shareCalls} />
    </article>
  );
}

/** "Mac · Chrome": where the user approved this connection. */
function sessionDevice(grant: SettingsMcpGrant | undefined): string {
  return userAgentLabel(grant?.approvedUserAgent) ?? "an unknown device";
}

function SessionRow({
  grant,
  name,
  now,
  disabled,
  onRevoke,
}: {
  grant: SettingsMcpGrant;
  name: string;
  now: Date;
  disabled: boolean;
  onRevoke: () => void;
}) {
  const device = userAgentLabel(grant.approvedUserAgent) ?? "Unknown device";
  const status = connectionStatus(grant, now);
  return (
    <FieldLabelRow layout="inline" label={device} description={status}>
      <Button
        className="settings-assistants-pane__session-revoke"
        variant="ghost"
        label="Revoke"
        aria-label={`Revoke ${name} on ${device}, ${status}`}
        disabled={disabled}
        onClick={onRevoke}
      />
    </FieldLabelRow>
  );
}
