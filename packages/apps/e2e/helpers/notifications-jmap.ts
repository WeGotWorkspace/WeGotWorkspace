import { expect, type APIRequestContext, type Request } from "@playwright/test";
import { API } from "./notifications-live";

/**
 * The notification inbox over JMAP (urn:wgw:jmap:notifications), for the
 * live notification specs: recognise the app's inbox requests in the
 * browser, and read or change a user's inbox from the test.
 */

const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:notifications"];
const JMAP_PATH = /\/api\/v1\/jmap$/;

type Call = [string, Record<string, unknown>, string];

export type InboxRow = {
  id: string;
  domain?: string;
  action?: string;
  title?: string;
  body?: string | null;
  data?: Record<string, unknown> | null;
  readAt?: string | null;
  createdAt?: string;
};

/** The method calls of a `POST /api/v1/jmap`, or null for any other request. */
export function jmapCalls(request: Request): Call[] | null {
  if (request.method() !== "POST" || !JMAP_PATH.test(new URL(request.url()).pathname)) return null;
  try {
    const body = request.postDataJSON() as { methodCalls?: Call[] } | null;
    return body?.methodCalls ?? null;
  } catch {
    return null;
  }
}

/** The bell's inbox read: `Notification/query` with `isUnread`, then `Notification/get`. */
export function isInboxRead(request: Request): boolean {
  const first = jmapCalls(request)?.[0];
  return (
    first?.[0] === "Notification/query" &&
    (first[1].filter as { isUnread?: unknown } | undefined)?.isUnread === true
  );
}

/** Any read of the inbox (the bell's, or Home's whole list). */
export function isAnyInboxRead(request: Request): boolean {
  return jmapCalls(request)?.[0]?.[0] === "Notification/query";
}

/** The ids of a `Notification/localAck`, or null. */
export function localAckIds(request: Request): string[] | null {
  const call = jmapCalls(request)?.find(([name]) => name === "Notification/localAck");
  return call ? ((call[1].ids as string[] | undefined) ?? []) : null;
}

/** The ids a `Notification/set` marks read, or null. */
export function readAckIds(request: Request): string[] | null {
  const call = jmapCalls(request)?.find(([name]) => name === "Notification/set");
  if (!call) return null;
  const update = (call[1].update ?? {}) as Record<string, { readAt?: unknown }>;
  return Object.entries(update)
    .filter(([, patch]) => patch.readAt !== null)
    .map(([id]) => id);
}

/** The rows a JMAP answer's `Notification/get` listed. */
export function listedRows(payload: unknown): InboxRow[] {
  const responses = (payload as { methodResponses?: Call[] } | null)?.methodResponses ?? [];
  const get = responses.find(([name]) => name === "Notification/get");
  return ((get?.[1].list as InboxRow[] | undefined) ?? []).slice();
}

/** One JMAP request as `token`'s user; throws on a method error. */
export async function inboxJmap(
  request: APIRequestContext,
  token: string,
  calls: (accountId: string) => Call[],
): Promise<Call[]> {
  const session = await request.get(`${API}/api/v1/jmap/session`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(session.ok(), await session.text()).toBeTruthy();
  const accountId = ((await session.json()) as { primaryAccounts: Record<string, string> })
    .primaryAccounts[USING[1]!]!;
  const response = await request.post(`${API}/api/v1/jmap`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { using: USING, methodCalls: calls(accountId) },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const responses = ((await response.json()) as { methodResponses: Call[] }).methodResponses;
  for (const [name, args] of responses) {
    if (name === "error") throw new Error(`JMAP error ${JSON.stringify(args)}`);
  }
  return responses;
}

/** The newest 100 rows of the inbox, unread only when `unread`. */
export async function inboxRows(
  request: APIRequestContext,
  token: string,
  opts: { unread?: boolean } = {},
): Promise<InboxRow[]> {
  const responses = await inboxJmap(request, token, (accountId) => [
    [
      "Notification/query",
      {
        accountId,
        ...(opts.unread ? { filter: { isUnread: true } } : {}),
        sort: [{ property: "createdAt", isAscending: false }],
        limit: 100,
      },
      "q",
    ],
    [
      "Notification/get",
      { accountId, "#ids": { resultOf: "q", name: "Notification/query", path: "/ids" } },
      "g",
    ],
  ]);
  return listedRows({ methodResponses: responses });
}

/** Marks rows read with one `Notification/set`. */
export async function markRead(
  request: APIRequestContext,
  token: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const readAt = new Date().toISOString();
  await inboxJmap(request, token, (accountId) => [
    [
      "Notification/set",
      { accountId, update: Object.fromEntries(ids.map((id) => [id, { readAt }])) },
      "s",
    ],
  ]);
}

/** Earlier specs leave unread rows on the shared account; start from none. */
export async function readEverything(request: APIRequestContext, token: string): Promise<void> {
  for (let rows = await inboxRows(request, token, { unread: true }); rows.length > 0;) {
    await markRead(
      request,
      token,
      rows.map((row) => row.id),
    );
    rows = await inboxRows(request, token, { unread: true });
  }
}

/**
 * {@link inboxRows} for the live-matrix specs, which sign in per user with `api()`.
 * The account id of a user's inbox is their username.
 */
export async function inboxRowsAs(
  api: (
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; json: unknown }>,
  user: string,
  opts: { unread?: boolean } = {},
): Promise<InboxRow[]> {
  const res = await api(user, "POST", "/jmap", {
    using: USING,
    methodCalls: [
      [
        "Notification/query",
        {
          accountId: user,
          ...(opts.unread ? { filter: { isUnread: true } } : {}),
          sort: [{ property: "createdAt", isAscending: false }],
          limit: 100,
        },
        "q",
      ],
      [
        "Notification/get",
        { accountId: user, "#ids": { resultOf: "q", name: "Notification/query", path: "/ids" } },
        "g",
      ],
    ],
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return listedRows(res.json);
}

/** {@link markRead} for the live-matrix specs. */
export async function markReadAs(
  api: (
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; json: unknown }>,
  user: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const readAt = new Date().toISOString();
  const res = await api(user, "POST", "/jmap", {
    using: USING,
    methodCalls: [
      [
        "Notification/set",
        { accountId: user, update: Object.fromEntries(ids.map((id) => [id, { readAt }])) },
        "s",
      ],
    ],
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}
