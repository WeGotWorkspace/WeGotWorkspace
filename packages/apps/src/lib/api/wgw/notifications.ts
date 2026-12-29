import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  NotificationInboxItem,
  NotificationInboxList,
} from "@/lib/models/notifications-types";
import { wgwApiBaseUrl, wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import {
  CORE_CAPABILITY,
  JmapClient,
  JmapRequestError,
  NOTIFICATIONS_CAPABILITY,
  type JmapInvocation,
  type JmapMethodErrorArgs,
} from "@/lib/jmap-client";
import { TRAFFIC_CLASS_HEADER } from "@/lib/traffic/request-governor";

/** The bell's page: the newest rows, like the REST list before it. */
export const INBOX_PAGE_SIZE = 100;

const USING = [CORE_CAPABILITY, NOTIFICATIONS_CAPABILITY];
const NEWEST_FIRST = [{ property: "createdAt", isAscending: false }];

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

/** The inbox's JMAP client (urn:wgw:jmap:notifications); the session is read once per page. */
function notificationsJmapClient(): JmapClient {
  cachedClient ??= new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetNotificationsJmapClientForTests(): void {
  cachedClient = null;
}

/**
 * One JMAP request over the inbox. A failure of the whole request, or a
 * method error, throws a {@link WgwRequestError} with an HTTP-like status,
 * so callers keep classifying on `status`: the read-ack queue retries 5xx
 * and network errors, and gives up on 4xx.
 */
async function inboxRequest(
  what: string,
  calls: (accountId: string) => JmapInvocation[],
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
): Promise<Record<string, unknown>[]> {
  const client = notificationsJmapClient();
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(NOTIFICATIONS_CAPABILITY);
    const response = await client.request(calls(accountId), USING, init);
    return response.methodResponses.map(([name, args]) => {
      if (name === "error") {
        const error = args as JmapMethodErrorArgs;
        const status = error.type === "serverFail" ? 500 : 400;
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

/**
 * The inbox, newest first, at most {@link INBOX_PAGE_SIZE} rows: the unread
 * rows for the bell, or every row. One `Notification/query` + `Notification/get`
 * in one request; `unreadCount` is the unread query's `total`.
 */
export async function listNotifications(opts?: {
  unread?: boolean;
  signal?: AbortSignal;
  /**
   * The list is on screen waiting for this read (page load, tab shown, a pushed state). The
   * backup poll leaves it off: it is marked `background`, so the traffic governor paces it.
   */
  foreground?: boolean;
}): Promise<NotificationInboxList> {
  const unread = opts?.unread === true;
  const [query, get, unreadQuery] = await inboxRequest(
    "Notification/query",
    (accountId) => [
      [
        "Notification/query",
        {
          accountId,
          ...(unread ? { filter: { isUnread: true } } : {}),
          sort: NEWEST_FIRST,
          limit: INBOX_PAGE_SIZE,
          calculateTotal: true,
        },
        "q",
      ],
      [
        "Notification/get",
        { accountId, "#ids": { resultOf: "q", name: "Notification/query", path: "/ids" } },
        "g",
      ],
      // The whole inbox still needs the unread count.
      ...(unread
        ? []
        : ([
            [
              "Notification/query",
              {
                accountId,
                filter: { isUnread: true },
                sort: NEWEST_FIRST,
                limit: 1,
                calculateTotal: true,
              },
              "u",
            ],
          ] as JmapInvocation[])),
    ],
    {
      ...(opts?.signal ? { signal: opts.signal } : {}),
      ...(opts?.foreground !== true ? { headers: { [TRAFFIC_CLASS_HEADER]: "background" } } : {}),
    },
  );
  const list = (get?.list ?? []) as NotificationInboxItem[];
  const total = (unread ? query : unreadQuery)?.total;
  return { list, unreadCount: typeof total === "number" ? total : 0 };
}

/**
 * Mark inbox rows read (and skip their push) in one `Notification/set`. At most
 * 100 ids; ids that are not the user's rows are ignored (#2154).
 */
export async function ackNotifications(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const readAt = new Date().toISOString();
  await inboxRequest("Notification/set", (accountId) => [
    [
      "Notification/set",
      { accountId, update: Object.fromEntries(ids.map((id) => [id, { readAt }])) },
      "s",
    ],
  ]);
}

/**
 * Tell the server a visible window (or a Meet call) showed these rows, so the
 * VAPID sweep skips push for them (`Notification/localAck`, no state change).
 * At most 100 ids; ids that are not the user's rows are ignored.
 */
export async function ackLocalNotifications(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await inboxRequest("Notification/localAck", (accountId) => [
    ["Notification/localAck", { accountId, ids: [...ids] }, "a"],
  ]);
}

export async function fetchVapidPublicKey(): Promise<string> {
  const res = await wgwFetch("/notifications/push/vapid-public-key");
  if (!res.ok) throw new WgwRequestError(`GET vapid-public-key failed (${res.status})`, res.status);
  const json = (await wgwReadJson(res)) as { publicKey?: string };
  return json.publicKey ?? "";
}

/**
 * `scope` is the installed app's manifest id, or `/` (see `push-scope.ts`).
 * Null leaves it out: the server then keeps the scopes it has.
 */
export async function subscribePush(
  subscription: PushSubscriptionJSON,
  scope: string | null,
): Promise<void> {
  const res = await wgwFetch("/notifications/push/subscriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.keys?.p256dh,
        auth: subscription.keys?.auth,
      },
      ...(scope === null ? {} : { scope }),
    }),
  });
  if (!res.ok)
    throw new WgwRequestError(`POST push subscription failed (${res.status})`, res.status);
}

export async function unsubscribePush(endpoint: string): Promise<void> {
  const res = await wgwFetch("/notifications/push/subscriptions", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
  if (!res.ok)
    throw new WgwRequestError(`DELETE push subscription failed (${res.status})`, res.status);
}
