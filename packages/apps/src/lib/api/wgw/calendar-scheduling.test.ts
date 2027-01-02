import { beforeEach, describe, expect, it, vi } from "vitest";

const { wgwFetch } = vi.hoisted(() => ({ wgwFetch: vi.fn() }));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch,
  wgwApiBaseUrl: () => "/api/v1",
  wgwSignedInUsername: () => "alice",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
}));

import {
  CalendarSchedulingGoneError,
  dismissCalendarSchedulingNotification,
  fetchCalendarSchedulingNotifications,
  readInviteesOverJmap,
  respondCalendarSchedulingNotification,
} from "@/lib/api/wgw/calendar-scheduling";
import { fakeCalendarExtrasServer } from "@/lib/api/wgw/calendar-extras-jmap.fixtures";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { httpStatusFromFlushError } from "@/lib/offline/core/outbox-error-status";

describe("the scheduling inbox over JMAP (#3228)", () => {
  beforeEach(() => {
    wgwFetch.mockReset();
  });

  it("asks for one page at a time until it has them all", async () => {
    const ids = Array.from({ length: 70 }, (_, index) => `n${index}`);
    const { calls } = fakeCalendarExtrasServer(wgwFetch, ({ name, args }) => {
      if (name === "CalendarSchedulingNotification/query") {
        const position = args.position as number;
        const limit = args.limit as number;
        return { ids: ids.slice(position, position + limit), position, total: ids.length };
      }
      const page = calls.at(-2)!.args;
      const position = page.position as number;
      return { list: ids.slice(position, position + 50).map((id) => ({ id })) };
    });

    const rows = await fetchCalendarSchedulingNotifications();

    expect(rows.map((row) => row.id)).toEqual(ids);
    const queries = calls.filter((call) => call.name.endsWith("/query"));
    expect(queries.map((call) => [call.args.position, call.args.limit])).toEqual([
      [0, 50],
      [50, 50],
    ]);
    expect(calls.filter((call) => call.name.endsWith("/get"))).toHaveLength(2);
  });

  it("an RSVP the server refuses carries the status", async () => {
    fakeCalendarExtrasServer(wgwFetch, () => ["error", { type: "forbidden" }]);

    const error = await respondCalendarSchedulingNotification("n1", "accepted").catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(WgwRequestError);
    expect(error).toMatchObject({ status: 403 });
    // The outbox sees a 403 and stops retrying it (#1646).
    expect(httpStatusFromFlushError(error)).toBe(403);
  });

  it("sends the answer with its calendar, occurrence and scope", async () => {
    const { calls } = fakeCalendarExtrasServer(wgwFetch, () => ({
      notification: { id: "n1", participationStatus: "accepted" },
    }));

    const row = await respondCalendarSchedulingNotification("n1", "accepted", {
      calendarId: "work",
      recurrenceId: "2026-01-05T09:00:00",
      scope: "future",
    });

    expect(row).toMatchObject({ id: "n1", participationStatus: "accepted" });
    expect(calls[0]).toEqual({
      name: "CalendarSchedulingNotification/respond",
      args: {
        accountId: "a1",
        id: "n1",
        participationStatus: "accepted",
        calendarId: "work",
        recurrenceId: "2026-01-05T09:00:00",
        scope: "future",
      },
    });
  });

  it("a dismiss the server cannot do carries the status", async () => {
    fakeCalendarExtrasServer(wgwFetch, () => ({
      notDestroyed: { n1: { type: "serverFail" } },
    }));

    await expect(dismissCalendarSchedulingNotification("n1")).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining("Could not dismiss invitation"),
    });
  });

  it("a dismiss destroys the notification", async () => {
    const { calls } = fakeCalendarExtrasServer(wgwFetch, () => ({ destroyed: ["n1"] }));

    await dismissCalendarSchedulingNotification("n1");

    expect(calls[0]).toEqual({
      name: "CalendarSchedulingNotification/set",
      args: { accountId: "a1", destroy: ["n1"] },
    });
  });

  it("a cancelled invitation is still CalendarSchedulingGoneError", async () => {
    fakeCalendarExtrasServer(wgwFetch, () => ["error", { type: "notFound" }]);
    await expect(respondCalendarSchedulingNotification("n1", "declined")).rejects.toBeInstanceOf(
      CalendarSchedulingGoneError,
    );

    fakeCalendarExtrasServer(wgwFetch, () => ({ notDestroyed: { n1: { type: "notFound" } } }));
    await expect(dismissCalendarSchedulingNotification("n1")).rejects.toBeInstanceOf(
      CalendarSchedulingGoneError,
    );
  });

  it("reads the invitee directory in the shape the shared read keeps", async () => {
    fakeCalendarExtrasServer(wgwFetch, () => ({
      list: [{ id: "bob", username: "bob" }],
      canSubmitEmail: true,
    }));

    await expect(readInviteesOverJmap()).resolves.toEqual({
      ok: true,
      status: 200,
      json: { list: [{ username: "bob" }], canSubmitEmail: true },
    });
  });
});
