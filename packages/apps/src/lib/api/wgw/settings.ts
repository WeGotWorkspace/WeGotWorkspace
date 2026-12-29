import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { SettingsProfileRequest } from "@wgw/openapi-types/settings-types";
import type { SettingsAppBootstrap } from "@/lib/api/mock/settings-bootstrap";
import {
  wgwEnsureFreshAccessToken,
  wgwFetch,
  wgwFetchPrincipal,
  wgwReadJson,
  wgwSettingsStateRead,
  wgwSignedInUsername,
  wgwUserSettingsRead,
} from "@/lib/api/wgw/http";
import {
  settingsStateFromUserSettings,
  updateUserSettings,
} from "@/lib/api/wgw/user-settings-jmap";
import { workspaceUserInitials } from "@/lib/workspace/workspace-session";
import type {
  WgwSettingsStateResponse,
  WgwSettingsUserGroup,
  WgwSettingsUserProfile,
} from "@/lib/api/wgw/types";
import type { SettingsUIData, SettingsMcpGrant } from "@/lib/models/settings-types";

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
    throw new WgwRequestError(`UserSettings/get failed (${stateRead.status})`, stateRead.status);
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

/**
 * The profile save over JMAP (`UserSettings/set`, #3221). A refusal throws the same
 * `WgwRequestError` the REST call did: 400 for a validation refusal (an email another account
 * uses, a short password) with the server's words, 403 with `current_password_invalid`, 429
 * past the sign-in limit. Callers classify on status.
 */
export async function saveSettingsProfile(
  input: SettingsProfileRequest,
  opts?: { signal?: AbortSignal },
): Promise<SettingsUIData> {
  await wgwEnsureFreshAccessToken();
  const accountId = wgwSignedInUsername();
  if (accountId === null) throw new WgwRequestError("UserSettings/set failed (401)", 401);
  const post = (body: object) =>
    wgwFetch("/jmap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: opts?.signal,
    });
  const result = await updateUserSettings(post, wgwReadJson, accountId, { ...input });
  if (!result.ok) {
    const { status, message, code } = result.failure;
    throw new WgwRequestError(message, status, code);
  }
  // The answer is the new UserSettings: every open tab and app uses it from now on.
  const state = typeof result.settings.state === "string" ? result.settings.state : null;
  wgwUserSettingsRead.set(result.settings, state);
  return mapWgwSettingsStateToUI(
    settingsStateFromUserSettings(result.settings) as unknown as WgwSettingsStateResponse,
  );
}

export async function listSettingsMcpGrants(opts?: {
  signal?: AbortSignal;
}): Promise<SettingsMcpGrant[]> {
  const res = await wgwFetch("/settings/mcp-grants", { signal: opts?.signal });
  if (!res.ok)
    throw new WgwRequestError(`GET /settings/mcp-grants failed (${res.status})`, res.status);
  const payload = (await wgwReadJson(res)) as { list?: SettingsMcpGrant[] };
  return Array.isArray(payload.list) ? payload.list : [];
}

export async function revokeSettingsMcpGrant(
  clientId: string,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  const res = await wgwFetch(`/settings/mcp-grants/${encodeURIComponent(clientId)}`, {
    method: "DELETE",
    signal: opts?.signal,
  });
  if (!res.ok)
    throw new WgwRequestError(
      `DELETE /settings/mcp-grants/${clientId} failed (${res.status})`,
      res.status,
    );
}
