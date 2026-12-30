import { splitOccurrenceKey, type CalendarEventsMap } from "@/lib/calendar-engine";
import { useConnectivity } from "@/hooks/use-connectivity";
import { usePolledPendingIds } from "@/lib/offline/core/use-polled-pending-ids";
import { listPendingCalendarEventIds } from "@/lib/offline/calendars/calendars-offline-store";

/**
 * Ids of calendar events with unsynced local changes, for the pending-sync mark.
 */
export function useCalendarPendingSync(
  username: string | null | undefined,
  refreshKey?: number,
): ReadonlySet<string> {
  const { online } = useConnectivity();
  return usePolledPendingIds(username, listPendingCalendarEventIds, online, refreshKey);
}

function eventMatchesPendingId(
  key: string,
  eventId: string | undefined,
  pendingIds: ReadonlySet<string>,
) {
  const masterKey = splitOccurrenceKey(key).masterId;
  return (
    pendingIds.has(key) || pendingIds.has(masterKey) || (eventId ? pendingIds.has(eventId) : false)
  );
}

/** Stamp `pendingOp` onto cached engine events so chips/hooks share the same pending set. */
export function applyPendingSyncToEngineEvents(
  events: CalendarEventsMap,
  pendingIds: ReadonlySet<string>,
): CalendarEventsMap {
  if (pendingIds.size === 0) return events;
  const next: CalendarEventsMap = new Map();
  for (const [key, event] of events) {
    next.set(
      key,
      eventMatchesPendingId(key, event.eventId, pendingIds)
        ? { ...event, pendingOp: event.pendingOp ?? "updated" }
        : event,
    );
  }
  return next;
}
