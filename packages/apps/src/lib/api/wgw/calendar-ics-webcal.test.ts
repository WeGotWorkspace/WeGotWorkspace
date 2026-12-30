import { afterEach, describe, expect, it, vi } from "vitest";

const { wgwFetch, wgwReadJson } = vi.hoisted(() => ({
  wgwFetch: vi.fn(),
  wgwReadJson: vi.fn(),
}));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch,
  wgwReadJson,
  wgwApiBaseUrl: () => "/api/v1",
  wgwSignedInUsername: () => "alice",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwErrorMessageFromBody: (body: string, status: number) => body || `HTTP ${status}`,
}));

import {
  createCalendarSubscriptionLive,
  getCalendarFeedLive,
  publishCalendarFeedLive,
  refreshStaleCalendarSubscriptionsLive,
  subscriptionIsStale,
  unpublishCalendarFeedLive,
} from "@/lib/api/wgw/calendar-ics-webcal";
import { fakeCalendarExtrasServer } from "@/lib/api/wgw/calendar-extras-jmap.fixtures";

function jsonResponse(status: number, body: unknown = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 404 ? "Not Found" : "OK",
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("calendar ICS/webcal client", () => {
  afterEach(() => {
    wgwFetch.mockReset();
    wgwReadJson.mockReset();
  });

  it("creates a subscription over JMAP and returns it", async () => {
    const { calls } = fakeCalendarExtrasServer(wgwFetch, () => ({
      created: {
        new: {
          id: "sub-1",
          url: "https://feeds.example.test/holidays.ics",
          calendarId: "holidays",
        },
      },
    }));

    const created = await createCalendarSubscriptionLive({
      url: "webcal://feeds.example.test/holidays.ics",
      name: "Holidays",
    });

    expect(calls).toEqual([
      {
        name: "CalendarSubscription/set",
        args: {
          accountId: "a1",
          create: { new: { url: "webcal://feeds.example.test/holidays.ics", name: "Holidays" } },
        },
      },
    ]);
    expect(created.calendarId).toBe("holidays");
  });

  it("forwards groupSlug on subscribe so the collection lands on a team principal", async () => {
    const { calls } = fakeCalendarExtrasServer(wgwFetch, () => ({
      created: { new: { id: "sub-team", calendarId: "team-holidays" } },
    }));

    await createCalendarSubscriptionLive({
      url: "https://feeds.example.test/holidays.ics",
      groupSlug: "team",
    });

    expect(calls[0]?.args.create).toEqual({
      new: { url: "https://feeds.example.test/holidays.ics", groupSlug: "team" },
    });
  });

  it("a refused subscription carries the status and the server's code", async () => {
    fakeCalendarExtrasServer(wgwFetch, () => ({
      notCreated: {
        new: { type: "forbidden", description: "Only Team admins", "wgw:code": "team_admin_only" },
      },
    }));

    await expect(
      createCalendarSubscriptionLive({ url: "https://a.test/a.ics", groupSlug: "team" }),
    ).rejects.toMatchObject({ status: 403, code: "team_admin_only" });
  });

  it("treats GET feed 404 as unpublished", async () => {
    wgwFetch.mockResolvedValue(jsonResponse(404));
    await expect(getCalendarFeedLive("default")).resolves.toBeNull();
    expect(wgwReadJson).not.toHaveBeenCalled();
  });

  it("publishes and unpublishes a calendar feed", async () => {
    wgwFetch.mockResolvedValueOnce(jsonResponse(201));
    wgwReadJson.mockResolvedValueOnce({
      httpsUrl: "https://example.test/api/v1/calendars/feeds/abc",
      webcalUrl: "webcal://example.test/api/v1/calendars/feeds/abc",
    });
    const published = await publishCalendarFeedLive("default");
    expect(wgwFetch).toHaveBeenCalledWith("/calendars/default/feed", { method: "POST" });

    wgwFetch.mockResolvedValueOnce(jsonResponse(200));
    wgwReadJson.mockResolvedValueOnce({
      httpsUrl: "https://example.test/api/v1/calendars/feeds/abc",
      webcalUrl: "webcal://example.test/api/v1/calendars/feeds/abc",
      mode: "busy",
    });
    await publishCalendarFeedLive("default", "busy");
    expect(wgwFetch).toHaveBeenCalledWith("/calendars/default/feed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "busy" }),
    });
    expect(published.webcalUrl.startsWith("webcal://")).toBe(true);

    wgwFetch.mockResolvedValueOnce(jsonResponse(204));
    await unpublishCalendarFeedLive("default");
    expect(wgwFetch).toHaveBeenCalledWith("/calendars/default/feed", { method: "DELETE" });
  });

  it("refreshes only stale subscriptions, twenty to a call", async () => {
    const stale = Array.from({ length: 21 }, (_, index) => ({
      id: `stale-${index}`,
      url: "https://b.test/b.ics",
      calendarId: `b${index}`,
      lastFetchedAt: "2020-01-01T00:00:00Z",
    }));
    const list = [
      {
        id: "fresh",
        url: "https://a.test/a.ics",
        calendarId: "a",
        lastFetchedAt: new Date().toISOString(),
      },
      ...stale,
    ];
    const { calls } = fakeCalendarExtrasServer(wgwFetch, ({ name, args }) =>
      name === "CalendarSubscription/get"
        ? { list }
        : { refreshed: Object.fromEntries((args.ids as string[]).map((id) => [id, { id }])) },
    );

    await expect(refreshStaleCalendarSubscriptionsLive()).resolves.toBe(true);

    const refreshes = calls.filter((call) => call.name === "CalendarSubscription/refresh");
    expect(refreshes.map((call) => (call.args.ids as string[]).length)).toEqual([20, 1]);
    expect(refreshes.flatMap((call) => call.args.ids as string[])).not.toContain("fresh");
  });

  it("a refresh the server refuses is thrown", async () => {
    fakeCalendarExtrasServer(wgwFetch, () => ({
      notRefreshed: { s1: { type: "notFound" } },
    }));

    await expect(
      refreshStaleCalendarSubscriptionsLive([
        { id: "s1", url: "https://a.test/a.ics", calendarId: "a", lastFetchedAt: null },
      ] as never),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("marks missing lastFetchedAt as stale", () => {
    expect(subscriptionIsStale(null)).toBe(true);
    expect(subscriptionIsStale(new Date().toISOString())).toBe(false);
  });
});
