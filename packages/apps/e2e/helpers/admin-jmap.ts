// Users and Teams as an admin over JMAP (urn:wgw:jmap:admin, #3230), in place of the
// removed REST admin routes for users and groups. Each helper sends one
// `AdminUser/set` or `AdminTeam/set` as `admin` (an organization admin; also the accountId).
import { api } from "./live-matrix";

const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:admin"];

export type AdminSetError = { type: string; description?: string };

/**
 * One admin write. `ok`: the request answered 200, without a method error, and the
 * create, update or destroy was not refused. Otherwise `error` says why.
 */
export type AdminResult = { ok: boolean; status: number; error?: AdminSetError; json: unknown };

export type AdminUserCreate = {
  username: string;
  password: string;
  displayName?: string;
  email?: string;
  /** Team slugs (the part after `principals/groups/`). */
  teams?: readonly string[];
  isAdmin?: boolean;
};

export type AdminUserPatch = {
  displayName?: string;
  email?: string;
  password?: string;
  enabled?: boolean;
  isAdmin?: boolean;
  /** Team slugs; replaces the user's Teams. */
  teams?: readonly string[];
};

type Response = [string, Record<string, unknown>, string];

const idSet = (ids: readonly string[]): Record<string, true> =>
  Object.fromEntries(ids.map((id) => [id, true] as const));

async function adminSet(
  admin: string,
  method: "AdminUser/set" | "AdminTeam/set",
  args: Record<string, unknown>,
): Promise<AdminResult> {
  const { status, json } = await api(admin, "POST", "/jmap", {
    using: USING,
    methodCalls: [[method, { accountId: admin, ...args }, "a"]],
  });
  if (status !== 200) return { ok: false, status, json, error: { type: `http${status}` } };
  const [name, result] =
    (json as { methodResponses?: Response[] } | null)?.methodResponses?.[0] ?? [];
  if (!result) return { ok: false, status, json, error: { type: "noResponse" } };
  if (name === "error") return { ok: false, status, json, error: result as AdminSetError };
  for (const bucket of ["notCreated", "notUpdated", "notDestroyed"]) {
    const refused = Object.values((result[bucket] ?? {}) as Record<string, AdminSetError>)[0];
    if (refused) return { ok: false, status, json, error: refused };
  }
  return { ok: true, status, json };
}

/** A create refused because the user or Team is there already (a previous run made it). */
export function alreadyThere(result: AdminResult): boolean {
  return !result.ok && result.status === 200 && /already/i.test(result.error?.description ?? "");
}

/** One line for an error message. */
export function describeAdmin(result: AdminResult): string {
  return `${result.status} ${JSON.stringify(result.error ?? result.json)}`;
}

/** Throws unless the write went through (or, with `allowExisting`, its target was there already). */
export function ensureAdmin(
  result: AdminResult,
  what: string,
  { allowExisting = false }: { allowExisting?: boolean } = {},
): void {
  if (result.ok || (allowExisting && alreadyThere(result))) return;
  throw new Error(`${what}: ${describeAdmin(result)}`);
}

export function adminCreateUser(admin: string, user: AdminUserCreate): Promise<AdminResult> {
  const { teams, ...rest } = user;
  return adminSet(admin, "AdminUser/set", {
    create: { new: { ...rest, ...(teams ? { teamIds: idSet(teams) } : {}) } },
  });
}

export function adminUpdateUser(
  admin: string,
  username: string,
  patch: AdminUserPatch,
): Promise<AdminResult> {
  const { teams, ...rest } = patch;
  return adminSet(admin, "AdminUser/set", {
    update: { [username]: { ...rest, ...(teams ? { teamIds: idSet(teams) } : {}) } },
  });
}

export function adminDeleteUser(admin: string, username: string): Promise<AdminResult> {
  return adminSet(admin, "AdminUser/set", { destroy: [username] });
}

/** Turns off the user's two-factor sign-in (a lost phone). */
export function adminResetMfa(admin: string, username: string): Promise<AdminResult> {
  return adminSet(admin, "AdminUser/set", { update: { [username]: { mfaEnabled: false } } });
}

/** A Team, with `members` in it from the start when given. */
export function adminCreateTeam(
  admin: string,
  slug: string,
  displayName: string,
  members?: readonly string[],
): Promise<AdminResult> {
  return adminSet(admin, "AdminTeam/set", {
    create: { new: { name: slug, displayName, ...(members ? { memberIds: idSet(members) } : {}) } },
  });
}

export function adminUpdateTeam(
  admin: string,
  slug: string,
  patch: { displayName?: string; members?: readonly string[] },
): Promise<AdminResult> {
  const { members, ...rest } = patch;
  return adminSet(admin, "AdminTeam/set", {
    update: { [slug]: { ...rest, ...(members ? { memberIds: idSet(members) } : {}) } },
  });
}

/** Adds one member; a user already in the Team is fine. */
export function adminAddTeamMember(
  admin: string,
  slug: string,
  user: string,
): Promise<AdminResult> {
  return adminSet(admin, "AdminTeam/set", { update: { [slug]: { [`memberIds/${user}`]: true } } });
}

export function adminRemoveTeamMember(
  admin: string,
  slug: string,
  user: string,
): Promise<AdminResult> {
  return adminSet(admin, "AdminTeam/set", { update: { [slug]: { [`memberIds/${user}`]: null } } });
}

export function adminDeleteTeam(admin: string, slug: string): Promise<AdminResult> {
  return adminSet(admin, "AdminTeam/set", { destroy: [slug] });
}
