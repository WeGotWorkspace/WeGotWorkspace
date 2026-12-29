import { Temporal } from "@/lib/datetime/temporal";
import { describe, expect, it } from "vitest";
import {
  BIRTHDAYS_CALENDAR_COLOR,
  buildBirthdayOverlay,
  EMPTY_BIRTHDAY_OVERLAY,
} from "@/calendar-core/src/calendar-birthday-overlay";
import { resolveCalendarOverlayPreview } from "@/calendar-core/src/calendar-overlay-preview";
import { withOverlayEvents } from "@/calendar-core/src/use-calendar-workspace-overlays";
import {
  birthdayOverlayKey,
  filterVisibleCalendarEventsKeepingOverlay,
  isRenderOnlyOverlayEvent,
  isRenderOnlyOverlayKey,
} from "@/lib/calendar/calendar-render-overlay";
import type { ContactBirthday } from "@/lib/contacts-birthdays/contact-birthdays";

const ada: ContactBirthday = {
  cardId: "ada",
  addressBookId: "default",
  addressBookName: "Personal",
  name: "Ada Lovelace",
  month: 12,
  day: 10,
  year: 1990,
};

const december = {
  start: Temporal.PlainDate.from("2026-12-01"),
  end: Temporal.PlainDate.from("2027-01-01"),
};

const availability = { periodsByUser: new Map(), members: [] };

describe("buildBirthdayOverlay", () => {
  it("paints one all-day, render-only row per birthday in the range", () => {
    const model = buildBirthdayOverlay([ada], december);
    expect(model.markers).toHaveLength(1);
    const [marker] = model.markers;
    expect(marker.key).toBe(birthdayOverlayKey("2026-12-10", "ada"));
    expect(marker.title).toBe("Ada Lovelace (36)");
    expect(marker.event).toMatchObject({
      overlayKind: "birthday",
      eventId: marker.key,
      data: { allDay: true, summary: "Ada Lovelace (36)", color: BIRTHDAYS_CALENDAR_COLOR },
    });
    expect(marker.event.calendarId).toBeUndefined();
    expect(marker.event.data.start.toString()).toBe("2026-12-10T00:00:00");
    expect(marker.event.data.duration?.toString()).toBe("P1D");
    expect(isRenderOnlyOverlayKey(marker.key)).toBe(true);
    expect(isRenderOnlyOverlayEvent(marker.event)).toBe(true);
  });

  it("fills a margin around the range so a swipe or a month grid's edge is not empty", () => {
    const january = {
      start: Temporal.PlainDate.from("2027-01-01"),
      end: Temporal.PlainDate.from("2027-02-01"),
    };
    expect(buildBirthdayOverlay([ada], january).markers.map((m) => m.key)).toEqual([
      birthdayOverlayKey("2026-12-10", "ada"),
    ]);
    const june = {
      start: Temporal.PlainDate.from("2027-06-01"),
      end: Temporal.PlainDate.from("2027-07-01"),
    };
    expect(buildBirthdayOverlay([ada], june).markers).toEqual([]);
  });

  it("covers a whole year for the year view", () => {
    const year = {
      start: Temporal.PlainDate.from("2027-01-01"),
      end: Temporal.PlainDate.from("2028-01-01"),
    };
    const dates = buildBirthdayOverlay([ada], year).markers.map((m) =>
      m.occurrence.date.toString(),
    );
    expect(dates).toContain("2027-12-10");
  });

  it("is empty without birthdays", () => {
    expect(buildBirthdayOverlay([], december)).toBe(EMPTY_BIRTHDAY_OVERLAY);
  });

  it("stays visible when every calendar is hidden", () => {
    const { events } = buildBirthdayOverlay([ada], december);
    expect(filterVisibleCalendarEventsKeepingOverlay(events, []).size).toBe(1);
  });
});

describe("resolveCalendarOverlayPreview for birthdays", () => {
  it("opens the birthday preview for a birthday key", () => {
    const { markers } = buildBirthdayOverlay([ada], december);
    const preview = resolveCalendarOverlayPreview(markers[0].key, undefined, {
      taskDueMarkers: [],
      birthdayMarkers: markers,
      availability,
    });
    expect(preview).toMatchObject({ kind: "birthday", key: markers[0].key });
  });

  it("returns null when the birthday is gone, and undefined for a real event", () => {
    const sources = { taskDueMarkers: [], birthdayMarkers: [], availability };
    expect(resolveCalendarOverlayPreview("birthday:2026-12-10:ada", undefined, sources)).toBeNull();
    expect(resolveCalendarOverlayPreview("standup", undefined, sources)).toBeUndefined();
  });
});

describe("Birthdays in the List presentation", () => {
  it("names the Birthdays calendar on list rows and joins the listed events", () => {
    const { events } = buildBirthdayOverlay([ada], december, "Birthdays");
    const [event] = events.values();
    expect(event.overlayLabel).toBe("Birthdays");
    const base = new Map();
    expect(withOverlayEvents(base, [new Map()])).toBe(base);
    expect([...(withOverlayEvents(base, [events])?.keys() ?? [])]).toEqual([...events.keys()]);
  });
});
