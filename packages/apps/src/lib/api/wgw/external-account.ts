/**
 * Whether the signed-in account is external: an invited guest, `origin = guest` (Epic #2840).
 *
 * The answer comes from `origin` in `UserSettings` (spec 2840, Identity), never from the username.
 * #2841 widens "no offline copy" to a per-resource rule for Project collaborators (federated
 * `fed-` users included); that change belongs here, in this one helper.
 *
 * An external account keeps no offline copy on the device: no Dexie account database, no
 * y-indexeddb rooms (collab runs in memory) and no Drive offline copies. The origin is kept
 * next to the session tokens, so it is known on a reload before `UserSettings` answers again.
 */
export const ACCOUNT_ORIGIN_KEY = "wgw.api.account_origin";

/** `1` when the guest works on a Project (`projectCollaborator` in `UserSettings`): that one keeps an offline copy. */
export const PROJECT_COLLABORATOR_KEY = "wgw.api.project_collaborator";

const ACCESS_TOKEN_KEY = "wgw.api.access_token";

/** Set once `UserSettings` has answered, or failed, in this page load. */
let originSettled = false;

/** The `origin` values that mean "keep nothing on this device". */
const EXTERNAL_ORIGINS: ReadonlySet<string> = new Set(["guest"]);

/** Stores the account's origin from `UserSettings`; anything else than a string forgets it. */
export function rememberAccountOrigin(origin: unknown): void {
  originSettled = true;
  if (typeof window === "undefined") return;
  try {
    if (typeof origin === "string" && origin) {
      window.localStorage.setItem(ACCOUNT_ORIGIN_KEY, origin);
    } else {
      window.localStorage.removeItem(ACCOUNT_ORIGIN_KEY);
    }
  } catch {
    // Blocked storage: the value stays unknown and the app treats the account as local.
  }
}

/** Stores whether the account works on a Project, from `UserSettings`. */
export function rememberProjectCollaborator(flag: unknown): void {
  const wasCollaborator = isProjectCollaboratorStored();
  storeProjectCollaborator(flag);
  // Removed from the last Project while the session lives on: the device copy goes now.
  if (wasCollaborator && flag === false && keepsNoOfflineCopy()) {
    void import("@/lib/offline/core/external-account-wipe").then((wipe) =>
      wipe.wipeExternalAccountCopies(),
    );
  }
}

function storeProjectCollaborator(flag: unknown): void {
  // A cached answer from before the field existed says nothing: keep what is stored.
  if (typeof window === "undefined" || flag === undefined) return;
  try {
    if (flag === true) window.localStorage.setItem(PROJECT_COLLABORATOR_KEY, "1");
    else window.localStorage.removeItem(PROJECT_COLLABORATOR_KEY);
  } catch {
    // Blocked storage: the account keeps no offline copy.
  }
}

function isProjectCollaboratorStored(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(PROJECT_COLLABORATOR_KEY) === "1";
  } catch {
    return false;
  }
}

export function forgetAccountOrigin(keepCollaboratorFlag = false): void {
  if (!keepCollaboratorFlag) storeProjectCollaborator(false);
  rememberAccountOrigin(null);
  originSettled = false;
}

/** The `UserSettings` read failed: a missing origin now means a local account, so offline members keep their copy. */
export function noteAccountOriginLookupFailed(): void {
  originSettled = true;
}

/**
 * A session is present and online but `UserSettings` has not stored the origin yet (a sign-out left
 * the previous account's caches behind). Until it does, nothing may be read from those caches or
 * opened as an on-device store: the account could be external.
 */
export function isAccountOriginPending(): boolean {
  if (typeof window === "undefined" || originSettled) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    return (
      window.localStorage.getItem(ACCOUNT_ORIGIN_KEY) === null &&
      Boolean(window.localStorage.getItem(ACCESS_TOKEN_KEY))
    );
  } catch {
    return false;
  }
}

export function isExternalAccount(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const origin = window.localStorage.getItem(ACCOUNT_ORIGIN_KEY);
    return origin !== null && EXTERNAL_ORIGINS.has(origin);
  } catch {
    return false;
  }
}

/**
 * Whether nothing of this account may be kept on the device: someone from outside with only
 * file shares. A guest who works on a Project (#2841) keeps an offline copy like a member.
 */
export function keepsNoOfflineCopy(): boolean {
  if (!isExternalAccount()) return false;
  try {
    return window.localStorage.getItem(PROJECT_COLLABORATOR_KEY) !== "1";
  } catch {
    return true;
  }
}

/**
 * Wraps a `UserSettings` load: an answer stores the origin, and a failure settles it as unknown, so
 * a missing origin then means a local account (an offline member keeps their copy).
 */
export async function settleAccountOrigin<
  T extends { ok: boolean; json?: Record<string, unknown> },
>(read: Promise<T>): Promise<T> {
  try {
    const answer = await read;
    if (answer.ok) {
      rememberAccountOrigin(answer.json?.origin);
      rememberProjectCollaborator(answer.json?.projectCollaborator);
    } else noteAccountOriginLookupFailed();
    return answer;
  } catch (error) {
    noteAccountOriginLookupFailed();
    throw error;
  }
}

/**
 * Someone from outside opens files shared with them: Drive lists them, Docs and Sheets edit
 * them. Meet pages open too, for a Project collaborator's channel (Epic #2841); the server
 * decides which channels. Nothing else in the suite is theirs.
 */
const EXTERNAL_APP_PATHS = ["/drive", "/docs", "/sheets", "/meet"] as const;

/**
 * A Project collaborator (#2841 chunk G) works in the Project: its calendar, tasks and notes,
 * and the Settings rows that are theirs. Never Contacts, Mail or the dashboard.
 */
const COLLABORATOR_APP_PATHS = [
  ...EXTERNAL_APP_PATHS,
  "/calendar",
  "/tasks",
  "/notes",
  "/settings",
] as const;

/** Where someone from outside starts, and lands from a page that is not theirs. */
export const EXTERNAL_HOME_PATH = "/drive";

/** Pages someone from outside opens; `collaborator` when they work on at least one Project. */
export function externalAccountMayOpen(pathname: string, collaborator = false): boolean {
  const paths: readonly string[] = collaborator ? COLLABORATOR_APP_PATHS : EXTERNAL_APP_PATHS;
  return paths.some((app) => pathname === app || pathname.startsWith(`${app}/`));
}

/** A page only a collaborator opens: wait for the Projects before sending a guest away from it. */
export function isCollaboratorOnlyPath(pathname: string): boolean {
  return externalAccountMayOpen(pathname, true) && !externalAccountMayOpen(pathname);
}
