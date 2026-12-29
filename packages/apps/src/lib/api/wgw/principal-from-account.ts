import { rememberAccountOrigin, rememberProjectCollaborator } from "@/lib/api/wgw/external-account";
import {
  meFromUserSettings,
  settingsStateFromUserSettings,
} from "@/lib/api/wgw/user-settings-jmap";
import { type WorkspaceSession, workspaceUserInitials } from "@/lib/workspace/workspace-session";

/** The signed-in member from one `UserSettings` answer (#3221): both shapes, one read. */
export function workspaceSessionFromUserSettings(
  settings: Record<string, unknown>,
): WorkspaceSession {
  return workspaceSessionFromAccountReads(
    meFromUserSettings(settings),
    settingsStateFromUserSettings(settings),
  );
}

/**
 * The signed-in member as the apps show them, from the two shapes of one `UserSettings` answer
 * (`me` and the settings shape); the settings `user` wins so every app agrees with Settings.
 */
export function workspaceSessionFromAccountReads(
  me: Record<string, unknown>,
  settingsState?: Record<string, unknown>,
): WorkspaceSession {
  // The account's origin (Epic #2840) rides along: `isExternalAccount()` reads it on later loads.
  rememberAccountOrigin(me.origin);
  rememberProjectCollaborator(me.projectCollaborator);
  const meUsername = typeof me.username === "string" ? me.username : "User";
  const candidate =
    settingsState?.user && typeof settingsState.user === "object"
      ? (settingsState.user as Record<string, unknown>)
      : undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const settingsUser = candidate && {
    username: text(candidate.username),
    displayName: text(candidate.displayName),
    email: text(candidate.email),
  };

  const username = settingsUser?.username?.trim() || meUsername;
  const explicitDisplayName =
    settingsUser?.displayName ?? text(me.displayName) ?? text(me.displayname) ?? text(me.name);
  const displayName =
    explicitDisplayName?.trim() ||
    username
      .trim()
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ") ||
    "User";
  return {
    user: {
      displayName,
      initials: workspaceUserInitials({ displayName }),
      username,
      email: settingsUser?.email ?? text(me.email),
    },
    viewerInboxLabel: "me",
  };
}
