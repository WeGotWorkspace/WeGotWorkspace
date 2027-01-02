import type { JmapCalendarEvent } from "@/lib/jmap-client";
import type {
  CalendarAPIOperations,
  CalendarDraft,
  CalendarEventDraft,
  CalendarInfo,
  CalendarPatch,
  CalendarSubscriptionDraft,
} from "@/lib/models/calendar-types";
import { DEFAULT_CALENDAR_COLOR } from "@/lib/calendar/calendar-colors";
import type { CalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import type { CalendarSubscription } from "@wgw/openapi-types/calendars-types";
import {
  createCalendarEventLive,
  createCalendarLive,
  deleteCalendarEventLive,
  deleteCalendarLive,
  fetchCalendarEventsInRangeLive,
  fetchCalendarLiveBootstrap,
  importEventsLive,
  patchCalendarEventLive,
  patchCalendarLive,
  searchCalendarSharePrincipalsLive,
} from "@/lib/api/wgw/calendar";
import { isServerUnreachableError, readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  ConnectivitySyncRunner,
  ConnectivitySyncRunnerRegistry,
} from "@/lib/offline/core/connectivity-sync-runner";
import { draftToJmapEvent } from "@/lib/calendar/calendar-wire";
import { applyCalendarEventPatch } from "@/lib/offline/calendars/calendars-patch-merge";
import { CALENDARS_DOMAIN } from "@/lib/offline/calendars/calendars-schema";
import {
  createTempCalendarEventId,
  createTempCalendarId,
  discardUnsentCalendarEvent,
  enqueueCoalescedCalendarEventUpdate,
  enqueueOutboxMutation,
  mergeCalendarRangeIntoCache,
  readCalendarBootstrapFromCache,
  removeCalendarEventFromCache,
  upsertCalendarEventInCache,
  writeCalendarBootstrapToCache,
} from "@/lib/offline/calendars/calendars-offline-store";
import {
  flushCalendarsOutbox,
  type CalendarOutboxFlushResult,
} from "@/lib/offline/calendars/calendars-outbox-flush";
import {
  reportCalendarsSchedulingConflicts,
  reportCalendarsSyncConflicts,
} from "@/lib/offline/calendars/calendars-sync-conflicts";
import { readOfflineCalendarsUsername } from "@/lib/offline/core/offline-session";
import { calendarBootstrapWindow, type CalendarUtcRange } from "@/lib/calendar-load-window";
import { OfflineNotCachedError } from "@/lib/offline/core/offline-not-cached-error";

// Subscriptions, feeds and the scheduling inbox load on first use, so their JMAP
// client stays out of the entry chunk (bundle-size ratchet).
const webcalApi = () => import("@/lib/api/wgw/calendar-ics-webcal");
const schedulingApi = () => import("@/lib/api/wgw/calendar-scheduling");

function rethrowUnlessOfflineQueue(error: unknown): void {
  if (error instanceof DOMException && error.name === "AbortError") throw error;
  if (!isServerUnreachableError(error)) throw error;
}

function requireOnline(action: string): void {
  if (!readBrowserOnline()) {
    throw new Error(`${action} requires a connection`);
  }
}

function withSubscriptionUrls(
  bootstrap: CalendarAppBootstrap,
  list: CalendarSubscription[],
): CalendarAppBootstrap {
  if (list.length === 0) return bootstrap;
  const urlById = new Map(list.map((row) => [row.id, row.url]));
  return {
    ...bootstrap,
    data: {
      ...bootstrap.data,
      calendars: bootstrap.data.calendars.map((calendar) => {
        const url = calendar.subscriptionId ? urlById.get(calendar.subscriptionId) : undefined;
        return url ? { ...calendar, subscriptionUrl: url } : calendar;
      }),
    },
  };
}

const syncRunnerRegistry = new ConnectivitySyncRunnerRegistry<CalendarOutboxFlushResult>(
  CALENDARS_DOMAIN,
);

async function flushCalendarsOutboxAndReport(username: string): Promise<CalendarOutboxFlushResult> {
  if (!readBrowserOnline()) {
    return { conflicts: [], schedulingConflicts: [], bootstrap: null };
  }
  const result = await flushCalendarsOutbox(username);
  reportCalendarsSyncConflicts(result.conflicts);
  reportCalendarsSchedulingConflicts(result.schedulingConflicts);
  return result;
}

function runnerFor(username: string): ConnectivitySyncRunner<CalendarOutboxFlushResult> {
  return syncRunnerRegistry.getOrCreate(username, async () =>
    flushCalendarsOutboxAndReport(username),
  );
}

function optimisticEventFromDraft(tempId: string, draft: CalendarEventDraft): JmapCalendarEvent {
  return { ...draftToJmapEvent(draft), id: tempId } as JmapCalendarEvent;
}

async function queueOfflineCreate(
  username: string,
  draft: CalendarEventDraft,
): Promise<JmapCalendarEvent> {
  const tempId =
    typeof draft.id === "string" && draft.id.startsWith("local-")
      ? draft.id
      : createTempCalendarEventId();
  const optimistic = optimisticEventFromDraft(tempId, draft);
  await upsertCalendarEventInCache(username, optimistic, true);
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: CALENDARS_DOMAIN,
    op: "create",
    payload: JSON.stringify({ creationId: tempId, tempEventId: tempId, draft }),
  });
  return optimistic;
}

async function resolveCachedEvent(
  username: string,
  eventId: string,
): Promise<JmapCalendarEvent | undefined> {
  const cached = await readCalendarBootstrapFromCache(username);
  return cached?.data.events.find((event) => event.id === eventId);
}

async function writeCalendarsToCache(
  username: string,
  mutate: (calendars: CalendarInfo[]) => CalendarInfo[],
): Promise<void> {
  const readAt = Date.now();
  const cached = await readCalendarBootstrapFromCache(username);
  if (!cached) return;
  // The window keeps a period merged between the read above and this write,
  // `requestedAt` what inbound sync stored between them (#2256).
  await writeCalendarBootstrapToCache(
    username,
    { ...cached, data: { ...cached.data, calendars: mutate(cached.data.calendars) } },
    { window: calendarBootstrapWindow(), requestedAt: readAt, rewrite: true },
  );
}

export function createHybridCalendarOperations(username: string): CalendarAPIOperations {
  const runner = runnerFor(username);

  return {
    createEvent: async (draft) => {
      if (!readBrowserOnline()) {
        return queueOfflineCreate(username, draft);
      }
      try {
        const event = await createCalendarEventLive(draft);
        await upsertCalendarEventInCache(username, event, false);
        await runner.flush();
        return event;
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        return queueOfflineCreate(username, draft);
      }
    },
    patchEvent: async (eventId, patch) => {
      // The cache is read only when the write has to be queued: an online write goes out
      // first, so a page left right after an edit still gets it out (the cache read is
      // slower than the time a reload leaves a page).
      const queueOffline = async () => {
        const existing = await resolveCachedEvent(username, eventId);
        if (!existing) {
          throw new Error("Event not found in cache");
        }
        const optimistic = applyCalendarEventPatch(existing, patch);
        await upsertCalendarEventInCache(username, optimistic, true);
        await enqueueCoalescedCalendarEventUpdate(username, eventId, patch);
        return optimistic;
      };
      if (!readBrowserOnline()) {
        return queueOffline();
      }
      try {
        const event = await patchCalendarEventLive(eventId, patch);
        await upsertCalendarEventInCache(username, event, false);
        await runner.flush();
        return event;
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        return queueOffline();
      }
    },
    importEvents: async (icsText, opts) => {
      if (!readBrowserOnline()) {
        throw new Error("ICS import requires an internet connection");
      }
      const result = await importEventsLive(icsText, opts);
      for (const event of result.list) {
        await upsertCalendarEventInCache(username, event, false);
      }
      return result;
    },
    deleteEvent: async (eventId) => {
      // Not sent yet (Undo of an offline create): drop its queued rows instead.
      if (eventId.startsWith("local-") && (await discardUnsentCalendarEvent(username, eventId))) {
        return;
      }
      const queueOffline = async () => {
        await removeCalendarEventFromCache(username, eventId);
        await enqueueOutboxMutation(username, {
          id: crypto.randomUUID(),
          domain: CALENDARS_DOMAIN,
          op: "delete",
          payload: JSON.stringify({ eventId }),
        });
      };
      if (!readBrowserOnline()) {
        await queueOffline();
        return;
      }
      try {
        await deleteCalendarEventLive(eventId);
        await removeCalendarEventFromCache(username, eventId);
        await runner.flush();
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        await queueOffline();
      }
    },
    createCalendar: async (draft: CalendarDraft) => {
      const queueOffline = async () => {
        const tempId = createTempCalendarId();
        const created: CalendarInfo = {
          id: tempId,
          name: draft.name,
          color: draft.color,
          mayWrite: true,
          mayShare: !draft.groupSlug,
          mayDelete: true,
          ...(draft.groupSlug
            ? { scope: "group" as const, groupSlug: draft.groupSlug }
            : { scope: "personal" as const }),
        };
        await writeCalendarsToCache(username, (calendars) => [...calendars, created]);
        await enqueueOutboxMutation(username, {
          id: crypto.randomUUID(),
          domain: CALENDARS_DOMAIN,
          op: "calendarCreate",
          payload: JSON.stringify({ creationId: tempId, tempCalendarId: tempId, draft }),
        });
        return created;
      };
      if (!readBrowserOnline()) {
        return queueOffline();
      }
      try {
        const created = await createCalendarLive(draft);
        await writeCalendarsToCache(username, (calendars) => [...calendars, created]);
        await runner.flush();
        return created;
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        return queueOffline();
      }
    },
    patchCalendar: async (calendarId: string, patch: CalendarPatch) => {
      const isShareMutation = patch.shareWith !== undefined;
      const isOwnerTransfer = patch.groupSlug !== undefined;
      const queueOffline = async () => {
        if (isShareMutation) {
          throw new Error("Sharing changes require a connection.");
        }
        if (isOwnerTransfer) {
          throw new Error("Owner changes require a connection.");
        }
        const cached = await readCalendarBootstrapFromCache(username);
        const existing = cached?.data.calendars.find((calendar) => calendar.id === calendarId);
        if (!existing) {
          throw new Error("Calendar not found in cache while offline");
        }
        const updated = { ...existing, ...patch };
        await writeCalendarsToCache(username, (calendars) =>
          calendars.map((calendar) => (calendar.id === calendarId ? updated : calendar)),
        );
        await enqueueOutboxMutation(username, {
          id: crypto.randomUUID(),
          domain: CALENDARS_DOMAIN,
          op: "calendarUpdate",
          payload: JSON.stringify({ calendarId, patch }),
        });
        return updated;
      };
      if (!readBrowserOnline()) {
        return queueOffline();
      }
      try {
        const updated = await patchCalendarLive(calendarId, patch);
        await writeCalendarsToCache(username, (calendars) =>
          calendars.map((calendar) => (calendar.id === calendarId ? updated : calendar)),
        );
        await runner.flush();
        return updated;
      } catch (error) {
        if (isShareMutation || isOwnerTransfer) throw error;
        rethrowUnlessOfflineQueue(error);
        return queueOffline();
      }
    },
    subscribeCalendar: async (draft: CalendarSubscriptionDraft) => {
      requireOnline("Subscribe");
      const subscription = await (
        await webcalApi()
      ).createCalendarSubscriptionLive({
        url: draft.url,
        ...(draft.name?.trim() ? { name: draft.name.trim() } : {}),
        ...(draft.color?.trim() ? { color: draft.color.trim() } : {}),
        ...(draft.groupSlug?.trim() ? { groupSlug: draft.groupSlug.trim() } : {}),
      });
      const groupSlug = draft.groupSlug?.trim() || null;
      const created: CalendarInfo = {
        id: subscription.calendarId,
        name: subscription.name?.trim() || draft.name?.trim() || "Subscribed calendar",
        color: subscription.color?.trim() || draft.color?.trim() || DEFAULT_CALENDAR_COLOR,
        mayWrite: false,
        mayDelete: true,
        subscriptionId: subscription.id,
        subscriptionUrl: subscription.url,
        ...(groupSlug ? { scope: "group" as const, groupSlug } : { scope: "personal" as const }),
      };
      await writeCalendarsToCache(username, (calendars) => [...calendars, created]);
      await runner.flush();
      return created;
    },
    getCalendarSubscription: async (subscriptionId) => {
      requireOnline("Load subscription");
      return (await webcalApi()).getCalendarSubscriptionLive(subscriptionId);
    },
    unsubscribeCalendar: async (subscriptionId) => {
      requireOnline("Unsubscribe");
      const subscription = await (
        await webcalApi()
      )
        .getCalendarSubscriptionLive(subscriptionId)
        .catch(() => null);
      await (await webcalApi()).deleteCalendarSubscriptionLive(subscriptionId);
      if (subscription?.calendarId) {
        await writeCalendarsToCache(username, (calendars) =>
          calendars.filter((calendar) => calendar.id !== subscription.calendarId),
        );
      }
      await runner.flush();
    },
    refreshStaleCalendarSubscriptions: async () => {
      if (!readBrowserOnline()) return false;
      return (await webcalApi()).refreshStaleCalendarSubscriptionsLive();
    },
    getCalendarFeed: async (calendarId) => {
      requireOnline("Load calendar feed");
      return (await webcalApi()).getCalendarFeedLive(calendarId);
    },
    publishCalendarFeed: async (calendarId, mode) => {
      requireOnline("Publish");
      return (await webcalApi()).publishCalendarFeedLive(calendarId, mode);
    },
    unpublishCalendarFeed: async (calendarId) => {
      requireOnline("Unpublish");
      await (await webcalApi()).unpublishCalendarFeedLive(calendarId);
    },
    searchSharePrincipals: (query) => searchCalendarSharePrincipalsLive(query, username),
    deleteCalendar: async (calendarId: string) => {
      const queueOffline = async () => {
        const cached = await readCalendarBootstrapFromCache(username);
        await writeCalendarsToCache(username, (calendars) =>
          calendars.filter((calendar) => calendar.id !== calendarId),
        );
        for (const event of cached?.data.events ?? []) {
          const eventCalendarId = Object.keys(event.calendarIds ?? {})[0];
          if (eventCalendarId === calendarId) {
            await removeCalendarEventFromCache(username, event.id);
          }
        }
        await enqueueOutboxMutation(username, {
          id: crypto.randomUUID(),
          domain: CALENDARS_DOMAIN,
          op: "calendarDelete",
          payload: JSON.stringify({ calendarId }),
        });
      };
      if (!readBrowserOnline()) {
        await queueOffline();
        return;
      }
      try {
        await deleteCalendarLive(calendarId);
        await writeCalendarsToCache(username, (calendars) =>
          calendars.filter((calendar) => calendar.id !== calendarId),
        );
        await runner.flush();
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        await queueOffline();
      }
    },
    listSchedulingNotifications: async () =>
      (await schedulingApi()).fetchCalendarSchedulingNotifications(),
    listInvitees: async () => (await schedulingApi()).fetchCalendarSchedulingInvitees(),
    respondSchedulingNotification: async (notificationId, status, respondOptions) => {
      const queueOffline = async () => {
        await enqueueOutboxMutation(username, {
          id: crypto.randomUUID(),
          domain: CALENDARS_DOMAIN,
          op: "respond-scheduling",
          payload: JSON.stringify({
            notificationId,
            participationStatus: status,
            ...(respondOptions?.calendarId ? { calendarId: respondOptions.calendarId } : {}),
            ...(respondOptions?.recurrenceId ? { recurrenceId: respondOptions.recurrenceId } : {}),
            ...(respondOptions?.scope ? { scope: respondOptions.scope } : {}),
          }),
        });
      };
      if (!readBrowserOnline()) {
        await queueOffline();
        return;
      }
      try {
        await (
          await schedulingApi()
        ).respondCalendarSchedulingNotification(notificationId, status, respondOptions);
        await runner.flush();
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        await queueOffline();
      }
    },
    dismissSchedulingNotification: async (notificationId) => {
      const queueOffline = async () => {
        await enqueueOutboxMutation(username, {
          id: crypto.randomUUID(),
          domain: CALENDARS_DOMAIN,
          op: "dismiss-scheduling",
          payload: JSON.stringify({ notificationId }),
        });
      };
      if (!readBrowserOnline()) {
        await queueOffline();
        return;
      }
      try {
        await (await schedulingApi()).dismissCalendarSchedulingNotification(notificationId);
        await runner.flush();
      } catch (error) {
        rethrowUnlessOfflineQueue(error);
        await queueOffline();
      }
    },
  };
}

export async function fetchCalendarHybridBootstrap(): Promise<CalendarAppBootstrap> {
  // The live snapshot only covers this window; events loaded for other periods
  // stay. One window for the fetch and the writes, also across midnight.
  const window = calendarBootstrapWindow();
  // The snapshot can be seconds old when it is written. `requestedAt` keeps
  // what inbound sync (also another tab's) stored in the meantime (#2256).
  let requestedAt = Date.now();
  const listSubscriptions = () =>
    webcalApi()
      .then((api) => api.listCalendarSubscriptionsLive())
      .catch(() => []);
  const subscriptions = readBrowserOnline() ? listSubscriptions() : undefined;
  let bootstrap = await fetchCalendarLiveBootstrap(window);
  const username = bootstrap.session.user.username;
  if (!username) {
    throw new Error("Calendar bootstrap missing username");
  }
  // Write first so pendingSync rows survive a live snapshot that raced ahead of
  // flush; then drain the outbox and return the merged cache (not the raw live
  // payload, which would revert optimistic patches in the UI).
  await writeCalendarBootstrapToCache(username, bootstrap, { window, requestedAt });
  if (readBrowserOnline()) {
    await runnerFor(username).flush();
    // Only the read goes out with the bootstrap: refreshes still wait for the outbox flush.
    const list = await (subscriptions ?? listSubscriptions());
    const refreshed = await (
      await webcalApi()
    )
      .refreshStaleCalendarSubscriptionsLive(list)
      .catch(() => false);
    if (refreshed) {
      requestedAt = Date.now();
      bootstrap = await fetchCalendarLiveBootstrap(window);
      await writeCalendarBootstrapToCache(username, bootstrap, { window, requestedAt });
      await runnerFor(username).flush();
    }
    const readAt = Date.now();
    const merged = await readCalendarBootstrapFromCache(username);
    bootstrap = withSubscriptionUrls(merged ?? bootstrap, list);
    await writeCalendarBootstrapToCache(username, bootstrap, {
      window,
      requestedAt: merged ? readAt : requestedAt,
      rewrite: merged !== null,
    });
  }
  const cached = await readCalendarBootstrapFromCache(username);
  return cached ?? bootstrap;
}

async function readCachedCalendarBootstrap(): Promise<CalendarAppBootstrap> {
  const username = readOfflineCalendarsUsername();
  if (username) {
    const cached = await readCalendarBootstrapFromCache(username);
    if (cached) return cached;
  }
  throw new OfflineNotCachedError("calendar");
}

export async function loadCalendarBootstrapHybrid(): Promise<CalendarAppBootstrap> {
  if (!readBrowserOnline()) return readCachedCalendarBootstrap();
  try {
    return await fetchCalendarHybridBootstrap();
  } catch (error) {
    // A server outage reads like offline (#3194): the cached calendar, when there is one.
    if (!isServerUnreachableError(error)) throw error;
    return readCachedCalendarBootstrap().catch(() => {
      throw error;
    });
  }
}

/**
 * Load one period outside the bootstrap window into the cache (#1675).
 * Offline, or while the server is unreachable (#3194), it keeps what is cached;
 * returns whether it loaded.
 */
export async function loadCalendarRangeHybrid(
  username: string,
  range: CalendarUtcRange,
): Promise<boolean> {
  if (!readBrowserOnline()) return false;
  const requestedAt = Date.now();
  let events: JmapCalendarEvent[];
  try {
    events = await fetchCalendarEventsInRangeLive(range);
  } catch (error) {
    if (isServerUnreachableError(error)) return false;
    throw error;
  }
  await mergeCalendarRangeIntoCache(username, range, events, { requestedAt });
  return true;
}

export function getCalendarsSyncRunner(
  username: string,
): ConnectivitySyncRunner<CalendarOutboxFlushResult> {
  return runnerFor(username);
}
