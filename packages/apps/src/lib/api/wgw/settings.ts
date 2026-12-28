import { apiErrorText } from "@/lib/api/wgw/error-text";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { SettingsProfileRequest } from "@wgw/openapi-types/settings-types";
import type { SettingsAppBootstrap } from "@/lib/api/mock/settings-bootstrap";
import {
  wgwEnsureFreshAccessToken,
  wgwFetch,
  wgwFetchPrincipal,
  wgwReadJson,
  wgwMeRead,
  wgwSettingsStateRead,
} from "@/lib/api/wgw/http";
import { workspaceUserInitials } from "@/lib/workspace/workspace-session";
import type {
  WgwSettingsStateResponse,
  WgwSettingsUserGroup,
  WgwSettingsUserProfile,
} from "@/lib/api/wgw/types";
import type { SettingsUIData, SettingsMcpGrant } from "@/lib/models/settings-types";
import {
  listAccountSecurity,
  setAccountSecurity,
  setErrorStatus,
} from "@/lib/api/wgw/account-security-jmap";

function toUser(raw: WgwSettingsUserProfile): SettingsUIData["user"] {
  return {
    username: raw.username,
    displayName: raw.displayName,
    email: raw.email,
  };
}

function toGroups(raw: WgwSettingsUserGroup[]): SettingsUIData["groups"] {
  return raw.map((group) => ({
    id: group.id,
    displayName: group.displayName,
    memberCount: group.memberCount,
    isTeamAdmin: group.isTeamAdmin,
  }));
}

export function mapWgwSettingsStateToUI(state: WgwSettingsStateResponse): SettingsUIData {
  return {
    user: toUser(state.user),
    groups: toGroups(state.groups),
    logoutUrl: state.logoutUrl,
    mcpEnabled: state.mcpEnabled === true,
  };
}

export async function fetchSettingsLiveBootstrap(): Promise<SettingsAppBootstrap> {
  const [session, stateRead] = await Promise.all([
    wgwFetchPrincipal(),
    wgwSettingsStateRead.read(),
  ]);
  if (!stateRead.ok)
    throw new WgwRequestError(`GET /settings/state failed (${stateRead.status})`, stateRead.status);
  const json = stateRead.json as unknown as WgwSettingsStateResponse;
  const data = mapWgwSettingsStateToUI(json);

  return {
    data,
    session: {
      user: {
        displayName: data.user.displayName,
        username: data.user.username,
        email: data.user.email,
        initials: workspaceUserInitials({ displayName: data.user.displayName }),
      },
      viewerInboxLabel: session.viewerInboxLabel,
    },
  };
}

async function requestSettings(
  path: "/settings/profile",
  body: object,
  opts?: { signal?: AbortSignal },
): Promise<WgwSettingsStateResponse> {
  const res = await wgwFetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts?.signal,
  });
  if (!res.ok) {
    const line = `PUT ${path} failed (${res.status})`;
    if (res.status !== 400) throw new WgwRequestError(line, res.status);
    // A 400 is a validation refusal (an email another account uses, a short password): the
    // server's words say why, so the toast or the field can show them. Callers classify on status.
    let message = line;
    let code: string | undefined;
    try {
      const payload = (await res.json()) as { code?: unknown };
      message = apiErrorText(payload) ?? message;
      if (typeof payload.code === "string" && payload.code !== "") code = payload.code;
    } catch {
      // Not a JSON body: keep the request line.
    }
    throw new WgwRequestError(message, res.status, code);
  }
  return (await wgwReadJson(res)) as WgwSettingsStateResponse;
}

export async function saveSettingsProfile(
  input: SettingsProfileRequest,
  opts?: { signal?: AbortSignal },
): Promise<SettingsUIData> {
  await wgwEnsureFreshAccessToken();
  const state = await requestSettings("/settings/profile", input, opts);
  // The answer is the new settings state: every open tab and app uses it from now on.
  wgwSettingsStateRead.set(state as unknown as Record<string, unknown>);
  wgwMeRead.invalidate();
  return mapWgwSettingsStateToUI(state);
}

/** The AI assistants the caller connected: the JMAP type `McpGrant` (#3229). */
export function listSettingsMcpGrants(opts?: {
  signal?: AbortSignal;
}): Promise<SettingsMcpGrant[]> {
  return listAccountSecurity<SettingsMcpGrant>("McpGrant", opts);
}

/** Disconnects an assistant at once. Already gone counts as done. */
export async function revokeSettingsMcpGrant(
  clientId: string,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  const answer = await setAccountSecurity("McpGrant", { destroy: [clientId] }, opts);
  const refused = answer.notDestroyed[clientId];
  if (refused && refused.type !== "notFound") {
    throw new WgwRequestError(
      `McpGrant/set destroy ${clientId} failed: ${refused.type}`,
      setErrorStatus(refused),
      refused.type,
    );
  }
}
