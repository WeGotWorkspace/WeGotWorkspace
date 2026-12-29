import "fake-indexeddb/auto";
import { Temporal } from "@/lib/datetime/temporal";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import type { JmapCalendarEvent } from "@/lib/jmap-client";
import {
  CALENDARS_DOMAIN,
  calendarsEventsTable,
  calendarsGroupsTable,
} from "@/lib/offline/calendars/calendars-schema";
import {
  enqueueOutboxMutation,
  listOutboxMutations,
  readCalendarBootstrapFromCache,
  upsertCalendarEventInCache,
  writeCalendarBootstrapToCache,
} from "@/lib/offline/calendars/calendars-offline-store";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";

const username = "bob";

function wireEvent(id: string, title: string): JmapCalendarEvent {
  return {
    "@type": "Event",
    id,
    uid: `urn:uuid:${id}`,
    calendarIds: { default: true },
    title,
    start: "2033-01-10T10:00:00",
    duration: "PT30M",
    timeZone: "Etc/UTC",
  } as JmapCalendarEvent;
}

const bootstrap = {
  session: {
    ...mockWorkspaceSession,
    user: { ...mockWorkspaceSession.user, username },
  },
  data: {
    calendars: [{ id: "default", name: "Personal", color: "#6366f1", isDefault: true }],
    events: [wireEvent("ev-1", "Standup")],
  },
} satisfies CalendarAppBootstrap;

const {
  createCalendarEventLive,
  patchCalendarEventLive,
  patchCalendarLive,
  fetchCalendarLiveBootstrap,
  fetchCalendarEventsInRangeLive,
  importEventsLive,
} = vi.hoisted(() => ({
  createCalendarEventLive: vi.fn(),
  patchCalendarEventLive: vi.fn(),
  patchCalendarLive: vi.fn(),
  fetchCalendarLiveBootstrap: vi.fn(),
  fetchCalendarEventsInRangeLive: vi.fn(),
  importEventsLive: vi.fn(),
  searchCalendarSharePrincipalsLive: vi.fn(),
}));

vi.mock("@/lib/api/wgw/calendar", () => ({
  createCalendarEventLive,
  patchCalendarEventLive,
  deleteCalendarEventLive: vi.fn(),
  createCalendarLive: vi.fn(),
  patchCalendarLive,
  deleteCalendarLive: vi.fn(),
  fetchCalendarLiveBootstrap,
  fetchCalendarEventsInRangeLive,
  importEventsLive,
  searchCalendarSharePrincipalsLive: vi.fn(),
}));

vi.mock("@/lib/api/wgw/calendar-ics-webcal", () => ({
  createCalendarSubscriptionLive: vi.fn(),
  deleteCalendarSubscriptionLive: vi.fn(),
  getCalendarFeedLive: vi.fn(),
  getCalendarSubscriptionLive: vi.fn(),
  listCalendarSubscriptionsLive: vi.fn(async () => []),
  publishCalendarFeedLive: vi.fn(),
  refreshStaleCalendarSubscriptionsLive: vi.fn(async () => false),
  unpublishCalendarFeedLive: vi.fn(),
}));

vi.mock("@/lib/offline/core/offline-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/offline-session")>()),
  readOfflineCalendarsUsername: () => "bob",
}));

vi.mock("@/lib/offline/core/browser-online", () => ({
  readBrowserOnline: vi.fn(() => true),
  isServerUnreachableError: vi.fn((error: unknown) => {
    if (error instanceof TypeError) {
      return error.message.toLowerCase().includes("network");
    }
    return false;
  }),
  subscribeBrowserOnline: vi.fn(() => () => undefined),
}));

import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  listCalendarSubscriptionsLive,
  refreshStaleCalendarSubscriptionsLive,
} from "@/lib/api/wgw/calendar-ics-webcal";
import {
  createHybridCalendarOperations,
  fetchCalendarHybridBootstrap,
  getCalendarsSyncRunner,
  loadCalendarBootstrapHybrid,
  loadCalendarRangeHybrid,
} from "@/lib/offline/calendars/calendars-hybrid-operations";

async function enqueuePendingCreate(): Promise<void> {
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: CALENDARS_DOMAIN,
    op: "create",
    payload: JSON.stringify({
      creationId: "local-1",
      tempEventId: "local-1",
      draft: {
        calendarId: "default",
        title: "Created",
        start: "2033-01-11T09:00:00",
        duration: "PT1H",
      },
    }),
  });
}

describe("flushCalendarsOutboxAndReport", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await writeCalendarBootstrapToCache(username, bootstrap);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips flush while offline and leaves outbox rows pending", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    createCalendarEventLive.mockRejectedValue(new TypeError("Failed to fetch"));
    await enqueuePendingCreate();

    await getCalendarsSyncRunner(username).flush();

    expect(createCalendarEventLive).not.toHaveBeenCalled();
    const rows = await listOutboxMutations(username);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.op).toBe("create");
    expect(rows[0]?.lastError).toBeUndefined();
    expect(rows[0]?.retries).toBe(0);
  });

  it("queues calendar collection CRUD while offline and keeps groups available", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    await writeCalendarBootstrapToCache(username, {
      ...bootstrap,
      data: {
        ...bootstrap.data,
        groups: [{ slug: "engineering", displayName: "Engineering" }],
      },
    });

    const operations = createHybridCalendarOperations(username);
    const created = await operations.createCalendar!({
      name: "Team",
      color: "#22c55e",
      groupSlug: "engineering",
    });
    expect(created.groupSlug).toBe("engineering");
    expect(created.scope).toBe("group");

    const renamed = await operations.patchCalendar!(created.id, { name: "Engineering" });
    expect(renamed.name).toBe("Engineering");

    await operations.deleteCalendar!(created.id);

    const rows = await listOutboxMutations(username);
    expect(rows.map((row) => row.op)).toEqual([
      "calendarCreate",
      "calendarUpdate",
      "calendarDelete",
    ]);
    const cached = await readCalendarBootstrapFromCache(username);
    expect(cached?.data.groups).toEqual([{ slug: "engineering", displayName: "Engineering" }]);
    expect(cached?.data.calendars.some((calendar) => calendar.id === created.id)).toBe(false);
  });

  it("reuses the engine temp id for offline create then patch", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);
    const created = await operations.createEvent({
      id: "local-engine-1",
      calendarId: "default",
      title: "Created",
      start: "2033-01-11T09:00:00",
      duration: "PT1H",
    });
    expect(created.id).toBe("local-engine-1");

    const patched = await operations.patchEvent("local-engine-1", {
      start: "2033-01-11T10:00:00",
    });
    expect(patched.start).toBe("2033-01-11T10:00:00");

    const cached = await readCalendarBootstrapFromCache(username);
    expect(cached?.data.events.find((event) => event.id === "local-engine-1")?.start).toBe(
      "2033-01-11T10:00:00",
    );
    const rows = await listOutboxMutations(username);
    expect(rows.map((row) => row.op)).toEqual(["create", "update"]);
    expect(JSON.parse(rows[1]?.payload ?? "{}").eventId).toBe("local-engine-1");
  });

  it("writes a duration patch into the Dexie cache while offline", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);
    const patched = await operations.patchEvent("ev-1", { duration: "PT2H" });
    expect(patched.duration).toBe("PT2H");

    const cached = await readCalendarBootstrapFromCache(username);
    expect(cached?.data.events.find((event) => event.id === "ev-1")?.duration).toBe("PT2H");
  });

  it("keeps the local update after reconnect when live bootstrap is still stale", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);
    await operations.patchEvent("ev-1", { title: "Offline edit" });

    vi.mocked(readBrowserOnline).mockReturnValue(true);
    fetchCalendarLiveBootstrap.mockResolvedValue(bootstrap);
    patchCalendarEventLive.mockResolvedValue(wireEvent("ev-1", "Offline edit"));

    const next = await fetchCalendarHybridBootstrap();

    expect(patchCalendarEventLive).toHaveBeenCalledWith("ev-1", { title: "Offline edit" });
    expect(next.data.events.find((event) => event.id === "ev-1")?.title).toBe("Offline edit");
    await expect(listOutboxMutations(username)).resolves.toHaveLength(0);
  });

  it("persists shareWith on cached calendars and refuses offline share grants", async () => {
    const shareWith = {
      alice: { mayRead: true, mayWrite: false, mayShare: false, mayDelete: false },
    };
    patchCalendarLive.mockResolvedValue({
      id: "default",
      name: "Personal",
      color: "#6366f1",
      isDefault: true,
      mayWrite: true,
      mayShare: true,
      shareWith,
    });

    const operations = createHybridCalendarOperations(username);
    const updated = await operations.patchCalendar!("default", { shareWith });
    expect(updated.shareWith).toEqual(shareWith);
    const cached = await readCalendarBootstrapFromCache(username);
    expect(cached?.data.calendars.find((calendar) => calendar.id === "default")?.shareWith).toEqual(
      shareWith,
    );

    vi.mocked(readBrowserOnline).mockReturnValue(false);
    await expect(
      operations.patchCalendar!("default", {
        shareWith: { bob: { mayWrite: true } },
      }),
    ).rejects.toThrow("Sharing changes require a connection.");
    await expect(listOutboxMutations(username)).resolves.toEqual([]);
  });

  it("refuses offline owner transfers", async () => {
    const operations = createHybridCalendarOperations(username);
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    await expect(operations.patchCalendar!("work", { groupSlug: "editorial" })).rejects.toThrow(
      "Owner changes require a connection.",
    );
    await expect(
      operations.patchCalendar!("default", { name: "Desk", groupSlug: null }),
    ).rejects.toThrow("Owner changes require a connection.");
    const renamed = await operations.patchCalendar!("default", { name: "Desk" });
    expect(renamed.name).toBe("Desk");
    await expect(listOutboxMutations(username)).resolves.toHaveLength(1);
  });

  it("flushes pending outbox rows when online", async () => {
    createCalendarEventLive.mockResolvedValue(wireEvent("ev-2", "Created"));
    await enqueuePendingCreate();

    await getCalendarsSyncRunner(username).flush();

    expect(createCalendarEventLive).toHaveBeenCalledTimes(1);
    await expect(listOutboxMutations(username)).resolves.toHaveLength(0);
  });

  it("lists subscriptions once on open and refreshes them only after the outbox flush", async () => {
    const subscriptions = [{ id: "sub-1", url: "https://feeds.example.test/holidays.ics" }];
    vi.mocked(listCalendarSubscriptionsLive).mockResolvedValueOnce(subscriptions as never);
    fetchCalendarLiveBootstrap.mockResolvedValue(bootstrap);
    createCalendarEventLive.mockResolvedValue(wireEvent("ev-2", "Created"));
    await enqueuePendingCreate();

    await fetchCalendarHybridBootstrap();

    expect(listCalendarSubscriptionsLive).toHaveBeenCalledTimes(1);
    expect(refreshStaleCalendarSubscriptionsLive).toHaveBeenCalledWith(subscriptions);
    expect(
      vi.mocked(refreshStaleCalendarSubscriptionsLive).mock.invocationCallOrder[0],
    ).toBeGreaterThan(createCalendarEventLive.mock.invocationCallOrder[0]!);
  });

  it("does not queue subscribe or publish while offline", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);
    await expect(
      operations.subscribeCalendar!({ url: "https://feeds.example.test/holidays.ics" }),
    ).rejects.toThrow(/requires a connection/);
    await expect(operations.publishCalendarFeed!("default")).rejects.toThrow(
      /requires a connection/,
    );
    await expect(listOutboxMutations(username)).resolves.toHaveLength(0);
  });

  it("Undo of an offline create drops its queued rows instead of queueing a delete (#1854)", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);
    const created = await operations.createEvent({
      id: "local-undo-1",
      calendarId: "default",
      title: "Created",
      start: "2033-01-11T09:00:00",
      duration: "PT1H",
    });
    await operations.patchEvent(created.id, { title: "Renamed" });

    await operations.deleteEvent(created.id);

    await expect(listOutboxMutations(username)).resolves.toEqual([]);
    const cached = await readCalendarBootstrapFromCache(username);
    expect(cached?.data.events.some((event) => event.id === "local-undo-1")).toBe(false);
  });

  it("still queues a delete offline for an event the server already has", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);

    await operations.deleteEvent("ev-1");

    const rows = await listOutboxMutations(username);
    expect(rows.map((row) => row.op)).toEqual(["delete"]);
  });
});

describe("hybrid importEvents", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await writeCalendarBootstrapToCache(username, bootstrap);
  });

  it("upserts imported events into Dexie when online", async () => {
    importEventsLive.mockResolvedValue({
      list: [wireEvent("imported-1", "Imported")],
      errors: [],
    });
    const operations = createHybridCalendarOperations(username);
    const result = await operations.importEvents!("BEGIN:VCALENDAR", { calendarId: "default" });

    expect(importEventsLive).toHaveBeenCalledWith("BEGIN:VCALENDAR", { calendarId: "default" });
    expect(result.list[0]?.id).toBe("imported-1");
    const cached = await readCalendarBootstrapFromCache(username);
    expect(cached?.data.events.some((event) => event.id === "imported-1")).toBe(true);
  });

  it("throws when offline and does not queue", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridCalendarOperations(username);
    await expect(
      operations.importEvents!("BEGIN:VCALENDAR", { calendarId: "default" }),
    ).rejects.toThrow(/internet connection/);
    expect(importEventsLive).not.toHaveBeenCalled();
    await expect(listOutboxMutations(username)).resolves.toHaveLength(0);
  });
});

describe("events outside the bootstrap window (#1675)", () => {
  const today = Temporal.Now.plainDateISO();
  const at = (id: string, date: Temporal.PlainDate, title: string): JmapCalendarEvent => ({
    ...wireEvent(id, title),
    start: `${date.toString()}T10:00:00`,
  });
  const inWindow = at("ev-now", today.add({ days: 7 }), "This week");
  const farAhead = at("ev-far-ahead", today.add({ years: 9 }), "Nine years ahead");
  const farBack = at("ev-far-back", today.subtract({ years: 2 }), "Two years back");
  const liveBootstrap = { ...bootstrap, data: { ...bootstrap.data, events: [inWindow] } };
  const cachedIds = async () =>
    ((await readCalendarBootstrapFromCache(username))?.data.events ?? []).map((event) => event.id);
  const weekAround = (date: Temporal.PlainDate) => ({
    utcStart: new Date(`${date.subtract({ days: 7 }).toString()}T00:00:00Z`),
    utcEnd: new Date(`${date.add({ days: 7 }).toString()}T00:00:00Z`),
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await calendarsEventsTable(db).clear();
    await writeCalendarBootstrapToCache(username, liveBootstrap);
    fetchCalendarLiveBootstrap.mockResolvedValue(liveBootstrap);
  });

  it.each([
    ["nine years ahead", farAhead],
    ["two years back", farBack],
  ])("keeps an event created online %s through later refreshes", async (_label, created) => {
    createCalendarEventLive.mockResolvedValue(created);
    const operations = createHybridCalendarOperations(username);
    await operations.createEvent({
      calendarId: "default",
      title: created.title ?? "",
      start: created.start,
      duration: "PT30M",
    });

    await fetchCalendarHybridBootstrap();
    const next = await fetchCalendarHybridBootstrap();

    expect(next.data.events.map((event) => event.id)).toEqual(
      expect.arrayContaining(["ev-now", created.id]),
    );
  });

  it("loads a period outside the window into the cache when online", async () => {
    const range = weekAround(today.add({ years: 9 }));
    fetchCalendarEventsInRangeLive.mockResolvedValue([farAhead]);

    await expect(loadCalendarRangeHybrid(username, range)).resolves.toBe(true);

    expect(fetchCalendarEventsInRangeLive).toHaveBeenCalledWith(range);
    expect(await cachedIds()).toEqual(expect.arrayContaining(["ev-now", "ev-far-ahead"]));
    // A later live refresh of the window keeps it.
    const next = await fetchCalendarHybridBootstrap();
    expect(next.data.events.some((event) => event.id === "ev-far-ahead")).toBe(true);
  });

  it("keeps the cache and loads nothing while offline", async () => {
    fetchCalendarEventsInRangeLive.mockResolvedValue([farBack]);
    await loadCalendarRangeHybrid(username, weekAround(today.subtract({ years: 2 })));
    vi.mocked(readBrowserOnline).mockReturnValue(false);

    await expect(
      loadCalendarRangeHybrid(username, weekAround(today.subtract({ years: 2 }))),
    ).resolves.toBe(false);

    expect(fetchCalendarEventsInRangeLive).toHaveBeenCalledTimes(1);
    expect(await cachedIds()).toEqual(expect.arrayContaining(["ev-now", "ev-far-back"]));
  });

  it("keeps the cache while the server is unreachable (#3194)", async () => {
    fetchCalendarEventsInRangeLive.mockRejectedValue(new TypeError("network request failed"));

    await expect(
      loadCalendarRangeHybrid(username, weekAround(today.subtract({ years: 2 }))),
    ).resolves.toBe(false);

    expect(await cachedIds()).toEqual(["ev-now"]);
  });

  it("starts from the cached calendar while the server is unreachable (#3194)", async () => {
    fetchCalendarLiveBootstrap.mockRejectedValue(new TypeError("network request failed"));

    const loaded = await loadCalendarBootstrapHybrid();

    expect(loaded.data.events.map((event) => event.id)).toEqual(["ev-now"]);
  });

  it("still throws a server error that is not an outage", async () => {
    const refused = Object.assign(new Error("refused"), { status: 500 });
    fetchCalendarLiveBootstrap.mockRejectedValue(refused);
    fetchCalendarEventsInRangeLive.mockRejectedValue(refused);

    await expect(loadCalendarBootstrapHybrid()).rejects.toBe(refused);
    await expect(
      loadCalendarRangeHybrid(username, weekAround(today.subtract({ years: 2 }))),
    ).rejects.toBe(refused);
  });
});

describe("a load that finishes after inbound sync stored an event (#2256)", () => {
  const inWindow = (id: string, title: string): JmapCalendarEvent => ({
    ...wireEvent(id, title),
    start: Temporal.Now.plainDateISO().add({ days: 7 }).toString() + "T10:00:00",
  });
  const cachedTitles = async () =>
    ((await readCalendarBootstrapFromCache(username))?.data.events ?? []).map(
      (event) => event.title,
    );

  beforeEach(async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await calendarsEventsTable(db).clear();
  });

  it("first load: an event stored while the live snapshot was in flight stays", async () => {
    fetchCalendarLiveBootstrap.mockImplementation(async () => {
      // Another tab's sync round stores an event the snapshot was too early for.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await upsertCalendarEventInCache(username, inWindow("ev-new", "Arrived"), false, false);
      return { ...bootstrap, data: { ...bootstrap.data, events: [inWindow("ev-1", "Standup")] } };
    });

    const loaded = await fetchCalendarHybridBootstrap();

    expect(loaded.data.events.map((event) => event.title).sort()).toEqual(["Arrived", "Standup"]);
    expect((await cachedTitles()).sort()).toEqual(["Arrived", "Standup"]);
  });

  it("period load: an event stored while the period was in flight stays", async () => {
    const range = {
      utcStart: new Date("2033-01-03T00:00:00Z"),
      utcEnd: new Date("2033-01-24T00:00:00Z"),
    };
    fetchCalendarEventsInRangeLive.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await upsertCalendarEventInCache(username, wireEvent("ev-far", "Arrived"), false, false);
      return [];
    });

    await loadCalendarRangeHybrid(username, range);

    expect(await cachedTitles()).toContain("Arrived");
  });
});

describe("Teams when the settings load fails", () => {
  const team = { slug: "engineering", displayName: "Engineering" };

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await calendarsGroupsTable(db).clear();
  });

  it("keeps unknown Teams unknown across reads when none were stored", async () => {
    fetchCalendarLiveBootstrap.mockResolvedValue(bootstrap);

    const first = await fetchCalendarHybridBootstrap();
    expect(first.data.groups).toBeUndefined();
    const second = await fetchCalendarHybridBootstrap();
    expect(second.data.groups).toBeUndefined();
    expect((await readCalendarBootstrapFromCache(username))?.data.groups).toBeUndefined();
  });

  it("keeps stored Teams through a failed settings response", async () => {
    await writeCalendarBootstrapToCache(username, {
      ...bootstrap,
      data: { ...bootstrap.data, groups: [team] },
    });
    fetchCalendarLiveBootstrap.mockResolvedValue(bootstrap);

    const next = await fetchCalendarHybridBootstrap();
    expect(next.data.groups).toEqual([team]);
  });

  it("reads a successful empty Team list back as []", async () => {
    fetchCalendarLiveBootstrap.mockResolvedValue({
      ...bootstrap,
      data: { ...bootstrap.data, groups: [] },
    });

    const next = await fetchCalendarHybridBootstrap();
    expect(next.data.groups).toEqual([]);
    expect((await readCalendarBootstrapFromCache(username))?.data.groups).toEqual([]);
  });
});
