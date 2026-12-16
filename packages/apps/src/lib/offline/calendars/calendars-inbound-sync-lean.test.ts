/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JmapClient } from "@/lib/jmap-client";
import {
  personalCalendar,
  recurringEvent,
  timedEvent,
  workCalendar,
} from "@/lib/jmap-client/mock/fixtures";
import { MockJmapServer } from "@/lib/jmap-client/mock/MockJmapServer";
import { syncCalendarEventChanges } from "@/lib/offline/calendars/calendars-inbound-sync";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

const cache = new Map<string, string | undefined>();
const opened = new Set<string>();
const cached = new Set<string>();

vi.mock("@/lib/offline/calendars/calendars-offline-store", () => ({
  listPendingCalendarEventIds: async () => [],
  upsertCalendarEventInCache: async (_user: string, event: { id: string; title?: string }) => {
    cache.set(event.id, event.title);
  },
  removeCalendarEventFromCache: async (_user: string, id: string) => {
    cache.delete(id);
  },
  upsertCalendarInCache: vi.fn(),
  removeCalendarFromCache: vi.fn(),
  listCachedEventsForCalendar: async () => [],
  listCachedCalendarEventIds: async () => [...cached],
}));
vi.mock("@/lib/offline/calendars/calendars-sync-conflicts", () => ({
  reportCalendarsSyncConflicts: vi.fn(),
}));
vi.mock("@/lib/offline/core/opened-items", () => ({
  readOpenedItemIds: async () => opened,
}));

/** `timedEvent` is a one-off in March 2026, long past; `recurringEvent` repeats. */
async function pullRemoteChanges() {
  const server = new MockJmapServer();
  server.seedCalendar(workCalendar);
  server.seedCalendar(personalCalendar);
  server.seedEvent(timedEvent);
  server.seedEvent(recurringEvent);
  const client = new JmapClient({ sessionUrl: server.sessionUrl, fetch: server.fetch });
  await client.connect();
  const accountId = client.primaryAccountId();
  client.setState(accountId, "CalendarEvent", server.state);
  server.remoteUpdateEvent("ev-timed", { title: "Past, renamed" });
  server.remoteUpdateEvent("ev-recurring", { title: "Weekly, renamed" });
  const nextYear = new Date().getUTCFullYear() + 1;
  server.remoteCreateEvent({
    "@type": "Event",
    uid: "uid-future",
    calendarIds: { "cal-work": true },
    title: "Upcoming",
    start: `${nextYear}-03-25T09:00:00`,
    duration: "PT30M",
  });
  await syncCalendarEventChanges("owner", { client, accountId, range: undefined });
  return [...cache.values()].sort();
}

describe("syncCalendarEventChanges by storage mode", () => {
  beforeEach(() => {
    localStorage.clear();
    cache.clear();
    opened.clear();
    cached.clear();
  });

  it("applies every changed event in full, as before", async () => {
    expect(await pullRemoteChanges()).toEqual(["Past, renamed", "Upcoming", "Weekly, renamed"]);
  });

  it("skips events that ended before the window in lean", async () => {
    setStorageMode("calendar", "lean");
    expect(await pullRemoteChanges()).toEqual(["Upcoming", "Weekly, renamed"]);
  });

  it("keeps an old event the user opened in lean", async () => {
    setStorageMode("calendar", "lean");
    opened.add("ev-timed");
    expect(await pullRemoteChanges()).toEqual(["Past, renamed", "Upcoming", "Weekly, renamed"]);
  });

  it("still applies a change to an old event that is already cached in lean", async () => {
    setStorageMode("calendar", "lean");
    cached.add("ev-timed");
    expect(await pullRemoteChanges()).toEqual(["Past, renamed", "Upcoming", "Weekly, renamed"]);
  });
});
