import { describe, expect, it, vi } from "vitest";
import { Temporal } from "@/lib/datetime/temporal";
import { UTC_TIMEZONE, type CalendarEventsMap, type IANATimeZone } from "@/lib/calendar-engine";
import { createDailySeriesState } from "@/lib/calendar-engine/tests/support/mockEvents.js";
import * as expandModule from "@/lib/calendar-engine";
import {
  adjacentRenderedEventRanges,
  cachedVisibleEventsInRange,
  prefetchVisibleEventsInRange,
  visibleEventsInRange,
} from "./renderedEvents.js";

const RANGE = {
  start: Temporal.PlainDateTime.from("2025-01-13T00:00:00"),
  end: Temporal.PlainDateTime.from("2025-01-20T00:00:00"),
};

describe("cachedVisibleEventsInRange", () => {
  it("returns the same map when events identity, range, and timezone are unchanged", () => {
    const expandSpy = vi.spyOn(expandModule, "expandEvents");
    const events = createDailySeriesState();
    const first = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    const second = cachedVisibleEventsInRange(first.cache, events, RANGE, "UTC");

    expect(second.value).toBe(first.value);
    expect(expandSpy).toHaveBeenCalledTimes(1);
    expandSpy.mockRestore();
  });

  it("recomputes when the events map is replaced", () => {
    const first = cachedVisibleEventsInRange(null, createDailySeriesState(), RANGE, "UTC");
    const second = cachedVisibleEventsInRange(first.cache, createDailySeriesState(), RANGE, "UTC");

    expect(second.value).not.toBe(first.value);
    expect(second.value.size).toBe(first.value.size);
  });

  it("recomputes when the visible range changes", () => {
    const events = createDailySeriesState();
    const first = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    const second = cachedVisibleEventsInRange(
      first.cache,
      events,
      {
        start: Temporal.PlainDateTime.from("2025-02-01T00:00:00"),
        end: Temporal.PlainDateTime.from("2025-02-08T00:00:00"),
      },
      "UTC",
    );

    expect(second.value).not.toBe(first.value);
    expect(second.value.size).toBe(0);
  });

  it("omits declined participants", () => {
    const events: CalendarEventsMap = new Map([
      [
        "accepted",
        {
          eventId: "accepted@example.test",
          participationStatus: "accepted",
          data: {
            start: Temporal.PlainDateTime.from("2025-01-13T09:00:00"),
            end: Temporal.PlainDateTime.from("2025-01-13T10:00:00"),
            summary: "Accepted",
          },
        },
      ],
      [
        "declined",
        {
          eventId: "declined@example.test",
          participationStatus: "declined",
          data: {
            start: Temporal.PlainDateTime.from("2025-01-13T11:00:00"),
            end: Temporal.PlainDateTime.from("2025-01-13T12:00:00"),
            summary: "Declined",
          },
        },
      ],
    ]);

    const { value } = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    expect(value.has("accepted")).toBe(true);
    expect(value.has("declined")).toBe(false);
  });

  it("reuses the previous range after navigating next and back", () => {
    const expandSpy = vi.spyOn(expandModule, "expandEvents");
    const events = createDailySeriesState();
    const first = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    const { next } = adjacentRenderedEventRanges(RANGE);
    const moved = cachedVisibleEventsInRange(first.cache, events, next, "UTC");
    const back = cachedVisibleEventsInRange(moved.cache, events, RANGE, "UTC");

    expect(back.value).toBe(first.value);
    expect(expandSpy).toHaveBeenCalledTimes(2);
    expandSpy.mockRestore();
  });

  it("resets cached entries when timezone changes", () => {
    const expandSpy = vi.spyOn(expandModule, "expandEvents");
    const events = createDailySeriesState();
    const first = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    cachedVisibleEventsInRange(first.cache, events, RANGE, "Europe/Amsterdam");

    expect(expandSpy).toHaveBeenCalledTimes(2);
    expandSpy.mockRestore();
  });
});

describe("adjacentRenderedEventRanges", () => {
  it("offsets the current duration on each side", () => {
    const { prev, next } = adjacentRenderedEventRanges(RANGE);
    expect(prev.start.toString()).toBe("2025-01-06T00:00:00");
    expect(prev.end.toString()).toBe("2025-01-13T00:00:00");
    expect(next.start.toString()).toBe("2025-01-20T00:00:00");
    expect(next.end.toString()).toBe("2025-01-27T00:00:00");
  });
});

describe("prefetchVisibleEventsInRange", () => {
  it("fills a missing neighbor so the later navigation does not re-expand", () => {
    const expandSpy = vi.spyOn(expandModule, "expandEvents");
    const events = createDailySeriesState();
    const first = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    const { next } = adjacentRenderedEventRanges(RANGE);
    const cache = prefetchVisibleEventsInRange(first.cache, events, next, "UTC");
    const neighbor = cachedVisibleEventsInRange(cache, events, next, "UTC");

    expect(neighbor.value).not.toBe(first.value);
    expect(expandSpy).toHaveBeenCalledTimes(2);
    expandSpy.mockRestore();
  });

  it("is a no-op when the range is already cached", () => {
    const expandSpy = vi.spyOn(expandModule, "expandEvents");
    const events = createDailySeriesState();
    const first = cachedVisibleEventsInRange(null, events, RANGE, "UTC");
    prefetchVisibleEventsInRange(first.cache, events, RANGE, "UTC");

    expect(expandSpy).toHaveBeenCalledTimes(1);
    expandSpy.mockRestore();
  });
});

describe("visibleEventsInRange display timezone", () => {
  it("keeps a UTC evening event that lands on the next day in Europe/Amsterdam", () => {
    const events: CalendarEventsMap = new Map([
      [
        "late-utc",
        {
          eventId: "late-utc@example.test",
          data: {
            start: Temporal.PlainDateTime.from("2025-01-12T23:30:00"),
            end: Temporal.PlainDateTime.from("2025-01-13T00:15:00"),
            summary: "Late UTC",
            timeZone: UTC_TIMEZONE,
          },
        },
      ],
    ]);
    const amsterdamDay = {
      start: Temporal.PlainDateTime.from("2025-01-13T00:00:00"),
      end: Temporal.PlainDateTime.from("2025-01-14T00:00:00"),
    };
    expect(visibleEventsInRange(events, amsterdamDay, "UTC").has("late-utc")).toBe(true);
    expect(visibleEventsInRange(events, amsterdamDay, "Europe/Amsterdam").has("late-utc")).toBe(
      true,
    );
  });

  it("keeps an Auckland afternoon event that lands on the previous day in Los Angeles", () => {
    const events: CalendarEventsMap = new Map([
      [
        "auckland-standup",
        {
          eventId: "auckland-standup@example.test",
          data: {
            start: Temporal.PlainDateTime.from("2026-09-30T15:00:00"),
            end: Temporal.PlainDateTime.from("2026-09-30T16:00:00"),
            summary: "Auckland standup",
            timeZone: "Pacific/Auckland" as IANATimeZone,
          },
        },
      ],
    ]);
    const losAngelesDay = {
      start: Temporal.PlainDateTime.from("2026-09-29T00:00:00"),
      end: Temporal.PlainDateTime.from("2026-09-30T00:00:00"),
    };
    expect(
      visibleEventsInRange(events, losAngelesDay, "America/Los_Angeles").has("auckland-standup"),
    ).toBe(true);
  });
});
