import { secondsFromModifiedAt } from "@/lib/api/wgw/drive";
import { connectingDriveJmapClient } from "@/lib/api/wgw/drive-jmap";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { normalizeApiVirtualPath as normalizePath } from "@/lib/files/api-path";
import {
  CORE_CAPABILITY,
  FILESHARE_CAPABILITY,
  JmapClient,
  JmapRequestError,
  type JmapInvocation,
  type JmapSetError,
} from "@/lib/jmap-client";
import type {
  DriveShare,
  DriveShareAtPath,
  DriveShareByPrincipal,
  DriveShareByPrincipalEntry,
  DriveShareCreateRequest,
  DriveShareInvite,
  DriveShareInviteCreateRequest,
  DriveSharePendingInvite,
  DriveSharePrincipalEntry,
  DriveShareRevokeAllPublicResult,
  DriveShareUpdateRequest,
  DriveSharedWithMeEntry,
} from "@wgw/openapi-types/drive-types";
import type { DriveShareMutationOpts } from "@/lib/files/drive-types";

/**
 * Drive shares and invitations over JMAP (`urn:wgw:jmap:fileshare`, #3223), loaded on first
 * use through `@/lib/api/wgw/drive-shares` so none of it is in the start-up bundle. The functions
 * keep the shapes the share dialogs and the shared-with-me list read, so no UI code changes:
 * a FileShare loses its JMAP-only properties on the way in, a refusal becomes the
 * `WgwRequestError` (status and code) the REST route threw.
 */

/** A FileShare as FileShare/get returns it. */
export type JmapFileShare = DriveShare & {
  isOwner: boolean;
  viaGroup: string | null;
  entry: DriveSharedWithMeEntry["entry"] | null;
  fileNodeId: string | null;
  invites: DriveSharePendingInvite[];
};

type SetResult = {
  created?: Record<string, Record<string, unknown>> | null;
  updated?: Record<string, Record<string, unknown> | null> | null;
  destroyed?: string[] | null;
  notCreated?: Record<string, JmapSetError> | null;
  notUpdated?: Record<string, JmapSetError> | null;
  notDestroyed?: Record<string, JmapSetError> | null;
};

// Its own copy: the client below is the fallback when Drive has no Session yet.
function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

function shareClient(): JmapClient {
  cachedClient ??= new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
  return cachedClient;
}

/**
 * The client a share request goes over: Drive's, when this page already fetched (or is fetching)
 * the JMAP Session and it names FileShare, so opening a file does not wait for a second Session
 * before its rights arrive; otherwise this module's own memoized client.
 */
async function connectedShareClient(): Promise<JmapClient> {
  const drive = await connectingDriveJmapClient()?.catch(() => null);
  if (drive?.isConnected && FILESHARE_CAPABILITY in drive.session.capabilities) return drive;
  return shareClient();
}

/** Test-only: drop the memoized client (and its session). */
export function resetDriveSharesJmapClientForTests(): void {
  cachedClient = null;
}

/** The REST status and code of a JMAP refusal, so callers keep classifying on them. */
function refusalStatus(type: string): { status: number; code: string } {
  switch (type) {
    case "notFound":
      return { status: 404, code: "not_found" };
    case "forbidden":
      return { status: 403, code: "forbidden" };
    case "stateMismatch":
      return { status: 409, code: "share_conflict" };
    case "rateLimit":
      return { status: 429, code: "rate_limited" };
    case "serverFail":
      return { status: 500, code: "server_error" };
    default:
      return { status: 400, code: "bad_request" };
  }
}

function refusal(where: string, type: string, description?: string): WgwRequestError {
  const { status, code } = refusalStatus(type);
  // The code is in the message: the share dialog reloads on `share_conflict`.
  return new WgwRequestError(
    `${where} failed (${status}): ${code}${description ? ` ${description}` : ""}`,
    status,
    code,
    description,
  );
}

/** One JMAP request; a method error throws, the responses come back in call order. */
async function shareRequest(
  where: string,
  calls: (accountId: string) => JmapInvocation[],
  signal?: AbortSignal,
): Promise<Record<string, unknown>[]> {
  try {
    const client = await connectedShareClient();
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(FILESHARE_CAPABILITY);
    // Read here, not at module load: modules that only import this one may mock the client.
    const using = [CORE_CAPABILITY, FILESHARE_CAPABILITY];
    const response = await client.request(calls(accountId), using, signal ? { signal } : undefined);
    return response.methodResponses.map(([name, args]) => {
      if (name === "error") {
        const error = args as { type: string; description?: string };
        throw refusal(where, error.type, error.description);
      }
      return args as Record<string, unknown>;
    });
  } catch (error) {
    if (error instanceof JmapRequestError) {
      throw new WgwRequestError(`${where} failed (${error.status ?? 502})`, error.status ?? 502);
    }
    throw error;
  }
}

async function shareSet(
  where: string,
  method: "FileShare/set" | "FileShareInvite/set",
  args: Record<string, unknown>,
  bucket: "created" | "updated" | "destroyed",
  key: string,
  opts?: DriveShareMutationOpts,
): Promise<Record<string, unknown> | null> {
  const [result] = (await shareRequest(
    where,
    (accountId) => [[method, { accountId, ...args }, "s"]],
    opts?.signal,
  )) as [SetResult];
  const failedBucket = (
    { created: "notCreated", updated: "notUpdated", destroyed: "notDestroyed" } as const
  )[bucket];
  const failed = result[failedBucket]?.[key];
  if (failed) throw refusal(where, failed.type, failed.description);
  if (bucket === "destroyed") return null;
  const done = result[bucket]?.[key];
  if (!done) throw new WgwRequestError(`${where} failed: no ${bucket} entry`, 502);
  return done;
}

/** The FileShare without the properties the REST share did not have. */
export function driveShareFromJmap(share: JmapFileShare | Record<string, unknown>): DriveShare {
  const {
    isOwner: _isOwner,
    viaGroup: _viaGroup,
    entry: _entry,
    fileNodeId: _fileNodeId,
    invites: _invites,
    ...rest
  } = share as JmapFileShare;
  return rest as DriveShare;
}

function sharedWithMeRow(share: JmapFileShare): DriveSharedWithMeEntry {
  const row: DriveSharedWithMeEntry = { share: driveShareFromJmap(share) };
  if (share.viaGroup) row.viaGroup = share.viaGroup;
  if (share.entry) {
    // Each entry's time comes from the ISO `modifiedAt`, like /files listings (#3137).
    row.entry = {
      ...share.entry,
      time: secondsFromModifiedAt(share.entry.modifiedAt, share.entry.time),
    };
  }
  if (share.fileNodeId) row.fileNodeId = share.fileNodeId;
  return row;
}

/** Shares per FileShare/query page; under the server's maxObjectsInGet (500). */
export const FILE_SHARE_PAGE_SIZE = 200;

/**
 * Every FileShare matching the filter, one page at a time: each request is FileShare/query
 * with `position`/`limit` and a FileShare/get of that page's ids, until `total` is reached.
 */
export async function fetchFileShares(
  filter: { isOwner?: boolean; path?: string },
  opts?: { signal?: AbortSignal },
): Promise<JmapFileShare[]> {
  const byId = new Map<string, JmapFileShare>();
  let position = 0;
  for (;;) {
    const at = position;
    const [query, got] = await shareRequest(
      "FileShare/query",
      (accountId) => [
        ["FileShare/query", { accountId, filter, position: at, limit: FILE_SHARE_PAGE_SIZE }, "q"],
        [
          "FileShare/get",
          { accountId, "#ids": { resultOf: "q", name: "FileShare/query", path: "/ids" } },
          "g",
        ],
      ],
      opts?.signal,
    );
    const { ids, total } = query as { ids: string[]; total: number };
    // A share that moved between pages may come twice: the id keeps one copy.
    for (const share of (got as { list: JmapFileShare[] }).list) byId.set(share.id, share);
    position += ids.length;
    // A short page is the last one, whatever `total` says.
    if (ids.length < FILE_SHARE_PAGE_SIZE || position >= total) return [...byId.values()];
  }
}

export async function fetchDriveShareAtPath(
  path: string,
  opts?: { signal?: AbortSignal },
): Promise<DriveShareAtPath> {
  const id = normalizePath(path);
  const [got] = await shareRequest(
    "FileSharePath/get",
    (accountId) => [["FileSharePath/get", { accountId, ids: [id] }, "p"]],
    opts?.signal,
  );
  const view = (got as { list: (DriveShareAtPath & { id: string })[] }).list[0];
  // The route answered 403 for a path the caller may not view or share; a view without
  // rights says the same.
  if (!view || typeof view.myRights !== "object" || view.myRights === null)
    throw refusal("FileSharePath/get", "forbidden", "Cannot share this path.");
  const { id: _id, ...atPath } = view;
  return atPath;
}

export async function fetchDriveShareByPrincipal(
  principal: string,
  scope?: string,
  opts?: { signal?: AbortSignal },
): Promise<DriveShareByPrincipal> {
  const [found] = await shareRequest(
    "FileShare/byPrincipal",
    (accountId) => [
      [
        "FileShare/byPrincipal",
        {
          accountId,
          principal: principal.trim(),
          ...(scope?.trim() ? { scope: normalizePath(scope) } : {}),
        },
        "b",
      ],
    ],
    opts?.signal,
  );
  const result = found as {
    principal: string;
    queriedPrincipalType: DriveShareByPrincipal["queriedPrincipalType"];
    list: DriveShareByPrincipalEntry[];
  };
  return {
    principal: result.principal,
    queriedPrincipalType: result.queriedPrincipalType,
    entries: result.list,
  };
}

export async function searchDriveSharePrincipals(
  query: string,
  opts?: { signal?: AbortSignal },
): Promise<DriveSharePrincipalEntry[]> {
  const [found] = await shareRequest(
    "FileShare/searchPrincipals",
    (accountId) => [["FileShare/searchPrincipals", { accountId, query: query.trim() }, "p"]],
    opts?.signal,
  );
  return (found as { list: DriveSharePrincipalEntry[] }).list;
}

export async function fetchDriveSharedWithMe(opts?: {
  signal?: AbortSignal;
}): Promise<DriveSharedWithMeEntry[]> {
  return (await fetchFileShares({ isOwner: false }, opts)).map(sharedWithMeRow);
}

export async function createDriveShare(
  body: DriveShareCreateRequest,
  opts?: DriveShareMutationOpts,
): Promise<DriveShare> {
  const created = await shareSet(
    "FileShare/set create",
    "FileShare/set",
    { create: { s: body } },
    "created",
    "s",
    opts,
  );
  return driveShareFromJmap(created!);
}

/** `/` and `~` escaped for a JSON Pointer segment (RFC 6901). */
function pointerSegment(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

export async function patchDriveShare(
  shareId: string,
  body: DriveShareUpdateRequest,
  opts?: DriveShareMutationOpts,
): Promise<DriveShare> {
  // The route merged `shareWith`; each entry is a `shareWith/<principal>` patch now.
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "shareWith" && value && typeof value === "object") {
      for (const [principal, grant] of Object.entries(value as Record<string, unknown>)) {
        patch[`shareWith/${pointerSegment(principal)}`] = grant;
      }
    } else {
      patch[key] = value;
    }
  }
  const updated = await shareSet(
    "FileShare/set update",
    "FileShare/set",
    { update: { [shareId]: patch } },
    "updated",
    shareId,
    opts,
  );
  return driveShareFromJmap(updated!);
}

export async function deleteDriveShare(
  shareId: string,
  opts?: DriveShareMutationOpts,
): Promise<void> {
  await shareSet(
    "FileShare/set destroy",
    "FileShare/set",
    { destroy: [shareId] },
    "destroyed",
    shareId,
    opts,
  );
}

function inviteFromJmap(invite: Record<string, unknown>): DriveShareInvite {
  const { shareId: _shareId, ...rest } = invite;
  return rest as DriveShareInvite;
}

export async function createDriveShareInvite(
  shareId: string,
  body: DriveShareInviteCreateRequest,
  opts?: DriveShareMutationOpts,
): Promise<DriveShareInvite> {
  const created = await shareSet(
    "FileShareInvite/set create",
    "FileShareInvite/set",
    { create: { i: { shareId, ...body } } },
    "created",
    "i",
    opts,
  );
  return inviteFromJmap(created!);
}

export async function deleteDriveShareInvite(
  _shareId: string,
  inviteId: string,
  opts?: DriveShareMutationOpts,
): Promise<void> {
  await shareSet(
    "FileShareInvite/set destroy",
    "FileShareInvite/set",
    { destroy: [inviteId] },
    "destroyed",
    inviteId,
    opts,
  );
}

export async function resendDriveShareInvite(
  _shareId: string,
  inviteId: string,
  opts?: DriveShareMutationOpts,
): Promise<DriveShareInvite> {
  const updated = await shareSet(
    "FileShareInvite/set resend",
    "FileShareInvite/set",
    { update: { [inviteId]: { resend: true } } },
    "updated",
    inviteId,
    opts,
  );
  return inviteFromJmap(updated!);
}

export async function revokeAllDrivePublicShares(
  path: string,
  opts?: DriveShareMutationOpts,
): Promise<DriveShareRevokeAllPublicResult> {
  const [result] = await shareRequest(
    "FileShare/revokePublic",
    (accountId) => [["FileShare/revokePublic", { accountId, path: normalizePath(path) }, "r"]],
    opts?.signal,
  );
  const { revokedCount, shareIds } = result as DriveShareRevokeAllPublicResult;
  return { revokedCount, shareIds };
}
