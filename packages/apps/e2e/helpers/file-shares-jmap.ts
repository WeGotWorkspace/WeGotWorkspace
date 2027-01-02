// Drive shares and invites over JMAP (#3223): `FileShare`, `FileShareInvite` and friends under
// `urn:wgw:jmap:fileshare` on `POST /api/v1/jmap`. Pure builders and readers, so every transport
// in e2e can use them: `api(user, "POST", FILE_SHARE_JMAP_PATH, body)` from live-matrix, a
// Playwright request context (`postFileShareJmap`), or a body handed to an in-page `fetch`.
// `accountId` is always the username whose token or cookies the request carries.
import type { APIRequestContext } from "@playwright/test";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";

export const FILE_SHARE_USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:fileshare"];
/** The JMAP endpoint below `/api/v1` (the `api()` helper's path). */
export const FILE_SHARE_JMAP_PATH = "/jmap";

export type JmapInvocation = [string, Record<string, unknown>, string];
export type FileShareJmapBody = { using: string[]; methodCalls: JmapInvocation[] };

export type ShareGrant = { access: "view" | "edit" | string };

export type FileShare = {
  id: string;
  path: string;
  kind: string;
  defaultAccess: string;
  publicToken: string | null;
  updatedAt: string;
  shareWith?: Record<string, ShareGrant>;
  isOwner?: boolean;
  /** Shared-with-me only: the shared node as the sharee sees it, or null. */
  entry?: { path?: string } | null;
  fileNodeId?: string | null;
  viaGroup?: string | null;
};

export type FileShareInvite = {
  id: string;
  shareId: string;
  email: string;
  access: string;
  inviteLink: string | null;
};

export type ShareCreate = {
  path: string;
  kind: "member" | "public";
  defaultAccess: "none" | "view" | "edit";
  shareWith?: Record<string, ShareGrant>;
  expiresAt?: string | null;
  password?: string;
};

export type SharePatch = {
  /** The share's current `updatedAt`: the update is refused when it moved on. */
  updatedAt: string;
  defaultAccess?: string;
  expiresAt?: string | null;
  password?: string | null;
  /** Merged per principal, as the old PATCH did; null drops a grant. */
  shareWith?: Record<string, ShareGrant | null>;
};

const body = (methodCalls: JmapInvocation[]): FileShareJmapBody => ({
  using: FILE_SHARE_USING,
  methodCalls,
});

/** A JSON Pointer segment (RFC 6901): a principal like `groups/team` becomes `groups~1team`. */
const pointer = (segment: string) => segment.replace(/~/g, "~0").replace(/\//g, "~1");

export function createShareBody(accountId: string, share: ShareCreate): FileShareJmapBody {
  return body([["FileShare/set", { accountId, create: { s: share } }, "0"]]);
}

export function updateShareBody(
  accountId: string,
  id: string,
  patch: SharePatch,
): FileShareJmapBody {
  const { shareWith, ...rest } = patch;
  const update: Record<string, unknown> = { ...rest };
  for (const [principal, grant] of Object.entries(shareWith ?? {})) {
    update[`shareWith/${pointer(principal)}`] = grant;
  }
  return body([["FileShare/set", { accountId, update: { [id]: update } }, "0"]]);
}

export function destroyShareBody(accountId: string, id: string): FileShareJmapBody {
  return body([["FileShare/set", { accountId, destroy: [id] }, "0"]]);
}

export function getShareBody(accountId: string, id: string): FileShareJmapBody {
  return body([["FileShare/get", { accountId, ids: [id] }, "0"]]);
}

function queryThenGet(accountId: string, filter: Record<string, unknown>): FileShareJmapBody {
  return body([
    ["FileShare/query", { accountId, filter }, "q"],
    [
      "FileShare/get",
      { accountId, "#ids": { resultOf: "q", name: "FileShare/query", path: "/ids" } },
      "g",
    ],
  ]);
}

/** The caller's own shares of exactly `path` (the share dialog's list). */
export function ownSharesAtPathBody(accountId: string, path: string): FileShareJmapBody {
  return queryThenGet(accountId, { isOwner: true, path });
}

/** Everything shared with the caller (the "Shared with me" view). */
export function sharedWithMeBody(accountId: string): FileShareJmapBody {
  return queryThenGet(accountId, { isOwner: false });
}

export function createInviteBody(
  accountId: string,
  shareId: string,
  email: string,
  access: "view" | "edit",
): FileShareJmapBody {
  return body([
    ["FileShareInvite/set", { accountId, create: { i: { shareId, email, access } } }, "0"],
  ]);
}

// --- reading the answer --------------------------------------------------------------------

/** The arguments of the response with `callId` (default: the last one); throws on a method error. */
export function jmapResult(json: unknown, callId?: string): Record<string, unknown> {
  const responses = (json as { methodResponses?: JmapInvocation[] } | null)?.methodResponses;
  if (!Array.isArray(responses) || responses.length === 0) {
    throw new Error(`Not a JMAP response: ${JSON.stringify(json)}`);
  }
  const found =
    callId === undefined ? responses.at(-1) : responses.find(([, , id]) => id === callId);
  if (!found) throw new Error(`No JMAP response ${callId}: ${JSON.stringify(json)}`);
  const [name, args] = found;
  if (name === "error") throw new Error(`JMAP method error: ${JSON.stringify(args)}`);
  return args;
}

function setOutcome<T>(
  json: unknown,
  done: "created" | "updated",
  failed: "notCreated" | "notUpdated",
  key: string,
): T {
  const args = jmapResult(json);
  const value = (args[done] as Record<string, T> | null | undefined)?.[key];
  if (value) return value;
  const error = (args[failed] as Record<string, unknown> | null | undefined)?.[key];
  throw new Error(`FileShare ${done} ${key} failed: ${JSON.stringify(error ?? args)}`);
}

export const createdShare = (json: unknown): FileShare =>
  setOutcome<FileShare>(json, "created", "notCreated", "s");

export const updatedShare = (json: unknown, id: string): FileShare =>
  setOutcome<FileShare>(json, "updated", "notUpdated", id);

export const createdInvite = (json: unknown): FileShareInvite =>
  setOutcome<FileShareInvite>(json, "created", "notCreated", "i");

export function destroyedShare(json: unknown, id: string): void {
  const args = jmapResult(json);
  if (((args.destroyed as string[] | null | undefined) ?? []).includes(id)) return;
  const error = (args.notDestroyed as Record<string, unknown> | null | undefined)?.[id];
  throw new Error(`FileShare destroy ${id} failed: ${JSON.stringify(error ?? args)}`);
}

/** The shares a get (or query + get) returned. */
export const sharesListed = (json: unknown): FileShare[] =>
  (jmapResult(json).list as FileShare[] | undefined) ?? [];

/** The single share a `getShareBody` asked for; throws when it is not found. */
export function gotShare(json: unknown, id: string): FileShare {
  const share = sharesListed(json).find((item) => item.id === id);
  if (!share) throw new Error(`FileShare ${id} not found: ${JSON.stringify(json)}`);
  return share;
}

// --- transport ------------------------------------------------------------------------------

/** Posts a body with a Playwright request context; throws on an HTTP failure. */
export async function postFileShareJmap(
  request: APIRequestContext,
  headers: Record<string, string>,
  jmapBody: FileShareJmapBody,
): Promise<unknown> {
  const response = await request.post(`${API}/api/v1/jmap`, { headers, data: jmapBody });
  if (!response.ok()) {
    throw new Error(`JMAP ${response.status()}: ${await response.text()}`);
  }
  return response.json();
}
