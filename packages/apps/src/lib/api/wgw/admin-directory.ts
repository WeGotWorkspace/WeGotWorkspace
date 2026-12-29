import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  ADMIN_CAPABILITY,
  CORE_CAPABILITY,
  JmapClient,
  JmapRequestError,
  type JmapInvocation,
  type JmapMethodErrorArgs,
} from "@/lib/jmap-client";
import type { AdminGroup, AdminUser } from "@/lib/models/admin-types";

/**
 * Users and Teams as the organization admin manages them, over JMAP (urn:wgw:jmap:admin,
 * #3230): `AdminUser` and `AdminTeam`. A write and the read of both lists after it travel
 * in one request.
 */

/** One `/query` page; the lists are read page by page until `total`. */
export const ADMIN_DIRECTORY_PAGE_SIZE = 500;

const USING = [CORE_CAPABILITY, ADMIN_CAPABILITY];
const GROUP_PREFIX = "principals/groups/";

type IdSet = Record<string, true>;

type WireAdminUser = {
  id: string;
  username: string;
  email: string;
  displayName: string;
  teamIds: IdSet;
  createdAt: string | null;
  enabled: boolean;
  isAdmin: boolean;
  mfaEnabled: boolean;
};

type WireAdminTeam = {
  id: string;
  name: string;
  displayName: string;
  memberIds: IdSet;
  teamAdminIds: IdSet;
};

type SetErrorArgs = { type: string; description?: string };

type SetResponse = {
  notCreated?: Record<string, SetErrorArgs>;
  notUpdated?: Record<string, SetErrorArgs>;
  notDestroyed?: Record<string, SetErrorArgs>;
};

export type AdminDirectory = { users: AdminUser[]; groups: AdminGroup[] };

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

/** The admin page's JMAP client; the session is read once per page. */
function adminJmapClient(): JmapClient {
  cachedClient ??= new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetAdminDirectoryClientForTests(): void {
  cachedClient = null;
}

/** A SetError as the error the REST route threw: 404 for an unknown id, else 400 (500 for serverFail). */
function setErrorToRequestError(what: string, error: SetErrorArgs): WgwRequestError {
  const status = error.type === "notFound" ? 404 : error.type === "serverFail" ? 500 : 400;
  return new WgwRequestError(
    error.description || `${what} failed (${error.type})`,
    status,
    error.type,
  );
}

/**
 * One request on the admin capability. A failure of the whole request, or a method error,
 * throws a {@link WgwRequestError} with an HTTP-like status, so callers keep classifying on
 * `status` as they did with the REST routes.
 */
async function adminRequest(
  what: string,
  calls: (accountId: string) => JmapInvocation[],
  signal?: AbortSignal,
): Promise<Record<string, unknown>[]> {
  const client = adminJmapClient();
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(ADMIN_CAPABILITY);
    const response = await client.request(calls(accountId), USING, signal ? { signal } : undefined);
    return response.methodResponses.map(([name, args]) => {
      if (name === "error") {
        const error = args as JmapMethodErrorArgs;
        const status = error.type === "serverFail" ? 500 : error.type === "forbidden" ? 403 : 400;
        throw new WgwRequestError(`${what} failed (${error.type})`, status, error.type);
      }
      return args;
    });
  } catch (error) {
    if (error instanceof JmapRequestError) {
      throw new WgwRequestError(`${what} failed (${error.status ?? 0})`, error.status ?? 0);
    }
    throw error;
  }
}

/** Query + get of both lists from `position`, as method calls (ids by back-reference). */
function pageCalls(
  accountId: string,
  userPosition: number,
  teamPosition: number,
): JmapInvocation[] {
  const calls: JmapInvocation[] = [];
  for (const [type, position] of [
    ["AdminUser", userPosition],
    ["AdminTeam", teamPosition],
  ] as const) {
    if (position < 0) continue;
    calls.push(
      [`${type}/query`, { accountId, position, limit: ADMIN_DIRECTORY_PAGE_SIZE }, `${type}-q`],
      [
        `${type}/get`,
        { accountId, "#ids": { resultOf: `${type}-q`, name: `${type}/query`, path: "/ids" } },
        `${type}-g`,
      ],
    );
  }
  return calls;
}

export function mapAdminUserToUI(user: WireAdminUser): AdminUser {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    groups: Object.keys(user.teamIds ?? {}).map((slug) => `${GROUP_PREFIX}${slug}`),
    createdAt: user.createdAt ?? null,
    enabled: user.enabled !== false,
    isAdmin: user.isAdmin === true,
    mfaEnabled: user.mfaEnabled === true,
  };
}

export function mapAdminTeamToUI(team: WireAdminTeam): AdminGroup {
  return {
    id: `${GROUP_PREFIX}${team.id}`,
    name: team.name,
    displayName: team.displayName,
    teamAdmins: Object.keys(team.teamAdminIds ?? {}),
  };
}

type Pages = { users: WireAdminUser[]; teams: WireAdminTeam[] };

/** Reads the page responses of {@link pageCalls}; returns the next positions (-1: done). */
function collectPages(
  responses: Record<string, unknown>[],
  into: Pages,
  userPosition: number,
  teamPosition: number,
): [number, number] {
  let index = 0;
  const next = (position: number, list: unknown[]): number => {
    if (position < 0) return -1;
    const query = responses[index] as { ids?: unknown[]; total?: number };
    const get = responses[index + 1] as { list?: unknown[] };
    index += 2;
    list.push(...(get.list ?? []));
    const seen = position + (query.ids?.length ?? 0);
    return (query.ids?.length ?? 0) > 0 && seen < (query.total ?? 0) ? seen : -1;
  };
  return [next(userPosition, into.users), next(teamPosition, into.teams)];
}

/**
 * Every user and Team, one page of each per request: one request for up to
 * {@link ADMIN_DIRECTORY_PAGE_SIZE} of each. `leading` calls (a write) go first in the first
 * request, so a write and the read after it are one request.
 */
async function readDirectory(
  what: string,
  signal?: AbortSignal,
  leading: (accountId: string) => JmapInvocation[] = () => [],
): Promise<{ directory: AdminDirectory; leadingResponses: Record<string, unknown>[] }> {
  const pages: Pages = { users: [], teams: [] };
  let positions: [number, number] = [0, 0];
  let leadingResponses: Record<string, unknown>[] = [];
  let first = true;
  while (positions[0] >= 0 || positions[1] >= 0) {
    const [userPosition, teamPosition] = positions;
    let leadCount = 0;
    const responses = await adminRequest(
      what,
      (accountId) => {
        const lead = first ? leading(accountId) : [];
        leadCount = lead.length;
        return [...lead, ...pageCalls(accountId, userPosition, teamPosition)];
      },
      signal,
    );
    if (first) leadingResponses = responses.slice(0, leadCount);
    first = false;
    positions = collectPages(responses.slice(leadCount), pages, userPosition, teamPosition);
  }
  return {
    directory: {
      users: pages.users.map(mapAdminUserToUI),
      groups: pages.teams.map(mapAdminTeamToUI),
    },
    leadingResponses,
  };
}

/** Every user and Team the admin page lists. */
export async function fetchAdminDirectory(opts?: {
  signal?: AbortSignal;
}): Promise<AdminDirectory> {
  return (await readDirectory("AdminUser/query", opts?.signal)).directory;
}

/** Throws the first SetError of a `/set` response, as the REST route's error. */
function throwSetError(what: string, set: SetResponse): void {
  for (const bucket of [set.notCreated, set.notUpdated, set.notDestroyed]) {
    const error = Object.values(bucket ?? {})[0];
    if (error) throw setErrorToRequestError(what, error);
  }
}

/**
 * One `AdminUser/set` or `AdminTeam/set`, then both lists, in one request. Throws the
 * SetError as a {@link WgwRequestError} (the list read is then not used).
 */
async function writeThenRead(
  type: "AdminUser" | "AdminTeam",
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AdminDirectory> {
  const what = `${type}/set`;
  const { directory, leadingResponses } = await readDirectory(what, signal, (accountId) => [
    [what, { accountId, ...args }, "set"],
  ]);
  throwSetError(what, (leadingResponses[0] ?? {}) as SetResponse);
  return directory;
}

const teamSlug = (groupIdOrSlug: string): string =>
  groupIdOrSlug.startsWith(GROUP_PREFIX) ? groupIdOrSlug.slice(GROUP_PREFIX.length) : groupIdOrSlug;

const idSet = (ids: readonly string[]): IdSet =>
  Object.fromEntries(ids.map((id) => [id, true] as const));

/** Team URIs (`principals/groups/x`) as an `AdminUser.teamIds` set; anything else is dropped. */
function teamIdsOf(groups: readonly string[]): IdSet {
  return idSet(groups.filter((group) => group.startsWith(GROUP_PREFIX)).map(teamSlug));
}

/** Usernames or principal URIs (`principals/x`) as an `AdminTeam.memberIds` set. */
function memberIdsOf(members: readonly string[]): IdSet {
  return idSet(
    members
      .map((member) =>
        member
          .trim()
          .replace(/^principals\//, "")
          .toLowerCase(),
      )
      .filter((member) => member !== ""),
  );
}

export function createAdminUser(
  input: {
    username: string;
    password: string;
    displayName: string;
    email?: string;
    groups?: string[];
    isAdmin?: boolean;
  },
  signal?: AbortSignal,
): Promise<AdminDirectory> {
  return writeThenRead(
    "AdminUser",
    {
      create: {
        new: {
          username: input.username,
          password: input.password,
          displayName: input.displayName,
          email: input.email ?? null,
          teamIds: teamIdsOf(input.groups ?? []),
          isAdmin: input.isAdmin ?? false,
        },
      },
    },
    signal,
  );
}

export function updateAdminUser(
  username: string,
  input: {
    displayName?: string;
    email?: string;
    password?: string;
    groups?: string[];
    enabled?: boolean;
    isAdmin?: boolean;
  },
  signal?: AbortSignal,
): Promise<AdminDirectory> {
  const { groups, ...rest } = input;
  const patch: Record<string, unknown> = { ...rest };
  if (groups !== undefined) patch.teamIds = teamIdsOf(groups);
  return writeThenRead("AdminUser", { update: { [username]: patch } }, signal);
}

export function destroyAdminUser(username: string, signal?: AbortSignal): Promise<AdminDirectory> {
  return writeThenRead("AdminUser", { destroy: [username] }, signal);
}

/** Resets the user's two-factor sign-in (a lost phone): `mfaEnabled: false`. */
export function resetAdminUserMfa(username: string, signal?: AbortSignal): Promise<AdminDirectory> {
  return writeThenRead("AdminUser", { update: { [username]: { mfaEnabled: false } } }, signal);
}

export function createAdminTeam(
  input: { name: string; displayName?: string },
  signal?: AbortSignal,
): Promise<AdminDirectory> {
  return writeThenRead(
    "AdminTeam",
    { create: { new: { name: input.name, displayName: input.displayName ?? input.name } } },
    signal,
  );
}

export function updateAdminTeam(
  groupIdOrSlug: string,
  input: { displayName?: string; members?: string[] },
  signal?: AbortSignal,
): Promise<AdminDirectory> {
  const patch: Record<string, unknown> = {};
  if (input.displayName !== undefined) patch.displayName = input.displayName;
  if (input.members !== undefined) patch.memberIds = memberIdsOf(input.members);
  return writeThenRead("AdminTeam", { update: { [teamSlug(groupIdOrSlug)]: patch } }, signal);
}

export function destroyAdminTeam(
  groupIdOrSlug: string,
  signal?: AbortSignal,
): Promise<AdminDirectory> {
  return writeThenRead("AdminTeam", { destroy: [teamSlug(groupIdOrSlug)] }, signal);
}
