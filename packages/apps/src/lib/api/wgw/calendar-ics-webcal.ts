import {
  CALENDAR_SETTINGS_CAPABILITY,
  calendarExtrasCall,
  setErrorToRequestError,
} from "@/lib/api/wgw/calendar-extras-jmap";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { JmapSetError } from "@/lib/jmap-client/core/types";
import {
  parseApiErrorJson,
  wgwErrorMessageFromBody,
  wgwFetch,
  wgwReadJson,
  wgwSignedInUsername,
} from "@/lib/api/wgw/http";
import { createTabSharedRead, TAB_READ_KEEP_MS } from "@/lib/api/wgw/tab-shared-read";
import type {
  CalendarFeed,
  CalendarSubscription,
  CalendarSubscriptionCreateRequest,
} from "@wgw/openapi-types/calendars-types";

/** Refresh remote ICS when last fetch is older than one hour (owner Calendar load). */
export const CALENDAR_SUBSCRIPTION_STALE_MS = 60 * 60 * 1000;

async function throwUnlessOk(res: Response, method: string, path: string): Promise<void> {
  if (res.ok || res.status === 204) return;
  const body = await res.text();
  const detail = wgwErrorMessageFromBody(body, res.status, res.statusText);
  const code = parseApiErrorJson(body)?.code;
  throw new WgwRequestError(
    `${method} ${path} failed (${res.status}): ${detail}`,
    res.status,
    typeof code === "string" ? code : undefined,
    detail,
  );
}

async function readOkJson<T>(res: Response, method: string, path: string): Promise<T> {
  await throwUnlessOk(res, method, path);
  return (await wgwReadJson(res)) as T;
}

/** Subscriptions are JMAP `CalendarSubscription` objects (#3228). */
const SUBSCRIPTION = "CalendarSubscription";

function refused(map: unknown, id: string, fallback: string): WgwRequestError | null {
  const setError = (map as Record<string, JmapSetError> | null | undefined)?.[id];
  return setError ? setErrorToRequestError(setError, fallback) : null;
}

/** The ICS subscriptions: Calendar and Meet each ask for them on open. */
const subscriptionsRead = createTabSharedRead<CalendarSubscription[]>({
  load: async () => {
    const response = await calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${SUBSCRIPTION}/get`, {
      ids: null,
    });
    return Array.isArray(response.list) ? (response.list as CalendarSubscription[]) : [];
  },
  identity: () => wgwSignedInUsername() ?? "",
  keepMs: TAB_READ_KEEP_MS,
  dropOnPush: true,
});

export async function listCalendarSubscriptionsLive(): Promise<CalendarSubscription[]> {
  return structuredClone(await subscriptionsRead.read());
}

export async function createCalendarSubscriptionLive(
  draft: CalendarSubscriptionCreateRequest,
): Promise<CalendarSubscription> {
  const response = await subscriptionsRead.afterWrite(() =>
    calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${SUBSCRIPTION}/set`, {
      create: { new: draft },
    }),
  );
  const failure = refused(response.notCreated, "new", "Could not subscribe to the calendar");
  if (failure) throw failure;
  return (response.created as Record<string, CalendarSubscription>).new as CalendarSubscription;
}

export async function getCalendarSubscriptionLive(id: string): Promise<CalendarSubscription> {
  const response = await calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${SUBSCRIPTION}/get`, {
    ids: [id],
  });
  const found = Array.isArray(response.list) ? (response.list[0] as CalendarSubscription) : null;
  if (!found) throw new WgwRequestError("Subscription not found.", 404, "notFound");
  return found;
}

export async function deleteCalendarSubscriptionLive(id: string): Promise<void> {
  const response = await subscriptionsRead.afterWrite(() =>
    calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${SUBSCRIPTION}/set`, {
      destroy: [id],
    }),
  );
  const failure = refused(response.notDestroyed, id, "Could not remove the subscription");
  if (failure) throw failure;
}

export async function refreshCalendarSubscriptionLive(id: string): Promise<CalendarSubscription> {
  const response = await subscriptionsRead.afterWrite(() =>
    calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${SUBSCRIPTION}/refresh`, { ids: [id] }),
  );
  const failure = refused(response.notRefreshed, id, "Could not refresh the subscription");
  if (failure) throw failure;
  return (response.refreshed as Record<string, CalendarSubscription>)[id] as CalendarSubscription;
}

export async function getCalendarFeedLive(calendarId: string): Promise<CalendarFeed | null> {
  const path = `/calendars/${encodeURIComponent(calendarId)}/feed`;
  const res = await wgwFetch(path);
  if (res.status === 404) return null;
  return readOkJson<CalendarFeed>(res, "GET", path);
}

export async function publishCalendarFeedLive(
  calendarId: string,
  mode?: "full" | "busy",
): Promise<CalendarFeed> {
  const path = `/calendars/${encodeURIComponent(calendarId)}/feed`;
  const res = await wgwFetch(path, {
    method: "POST",
    ...(mode
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) }
      : {}),
  });
  return readOkJson<CalendarFeed>(res, "POST", path);
}

export async function unpublishCalendarFeedLive(calendarId: string): Promise<void> {
  const path = `/calendars/${encodeURIComponent(calendarId)}/feed`;
  const res = await subscriptionsRead.afterWrite(() => wgwFetch(path, { method: "DELETE" }));
  await throwUnlessOk(res, "DELETE", path);
}

export function subscriptionIsStale(
  lastFetchedAt: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!lastFetchedAt) return true;
  const fetched = Date.parse(lastFetchedAt);
  return !Number.isFinite(fetched) || now - fetched >= CALENDAR_SUBSCRIPTION_STALE_MS;
}

/** The server refreshes at most this many feeds in one call. */
const REFRESH_IDS_PER_CALL = 20;

/** Refresh every stale subscription: one `CalendarSubscription/refresh` per 20 of them. */
export async function refreshStaleCalendarSubscriptionsLive(
  list?: CalendarSubscription[],
): Promise<boolean> {
  const stale = (list ?? (await listCalendarSubscriptionsLive()))
    .filter((subscription) => subscriptionIsStale(subscription.lastFetchedAt))
    .map((subscription) => subscription.id);
  for (let start = 0; start < stale.length; start += REFRESH_IDS_PER_CALL) {
    const ids = stale.slice(start, start + REFRESH_IDS_PER_CALL);
    const response = await calendarExtrasCall(
      CALENDAR_SETTINGS_CAPABILITY,
      `${SUBSCRIPTION}/refresh`,
      { ids },
    );
    for (const id of ids) {
      const failure = refused(response.notRefreshed, id, "Could not refresh the subscription");
      if (failure) throw failure;
    }
  }
  return stale.length > 0;
}
