import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import {
  withinWorkingHours,
  workingHoursOnStartDay,
} from "@/calendar-core/src/calendar-working-hours";

const weekdays = (start: string, end: string) =>
  [1, 2, 3, 4, 5].map((day) => ({ day, start, end }));
const at = (iso: string) => Temporal.Instant.from(iso);

describe("withinWorkingHours", () => {
  const amsterdam = { timeZone: "Europe/Amsterdam", days: weekdays("09:00", "17:00") };

  it("reads the hours in the teammate's zone", () => {
    // Monday 2030-01-07: 09:00–17:00 Amsterdam is 08:00Z–16:00Z.
    expect(
      withinWorkingHours(amsterdam, at("2030-01-07T08:00:00Z"), at("2030-01-07T16:00:00Z")),
    ).toBe(true);
    expect(
      withinWorkingHours(amsterdam, at("2030-01-07T07:30:00Z"), at("2030-01-07T08:30:00Z")),
    ).toBe(false);
    expect(
      withinWorkingHours(amsterdam, at("2030-01-07T15:30:00Z"), at("2030-01-07T16:30:00Z")),
    ).toBe(false);
  });

  it("holds local hours across the DST change", () => {
    // Monday 2030-04-01 is UTC+2: 09:00 local is 07:00Z.
    expect(
      withinWorkingHours(amsterdam, at("2030-04-01T07:00:00Z"), at("2030-04-01T08:00:00Z")),
    ).toBe(true);
    expect(
      withinWorkingHours(amsterdam, at("2030-04-01T06:30:00Z"), at("2030-04-01T07:30:00Z")),
    ).toBe(false);
  });

  it("treats a weekend day as off and joins a day ending at 24:00 with the next", () => {
    expect(
      withinWorkingHours(amsterdam, at("2030-01-12T10:00:00Z"), at("2030-01-12T11:00:00Z")),
    ).toBe(false);
    const nights = {
      timeZone: "UTC",
      days: [
        { day: 1, start: "18:00", end: "24:00" },
        { day: 2, start: "00:00", end: "02:00" },
      ],
    };
    expect(withinWorkingHours(nights, at("2030-01-07T23:00:00Z"), at("2030-01-08T01:00:00Z"))).toBe(
      true,
    );
  });

  it("never warns on a zone it cannot read", () => {
    const broken = { timeZone: "Mars/Olympus", days: [] };
    expect(withinWorkingHours(broken, at("2030-01-07T10:00:00Z"), at("2030-01-07T11:00:00Z"))).toBe(
      true,
    );
  });
});

describe("workingHoursOnStartDay", () => {
  it("gives the hours on the start day, or null on a day off", () => {
    const hours = { timeZone: "UTC", days: weekdays("08:00", "16:00") };
    expect(workingHoursOnStartDay(hours, at("2030-01-07T20:00:00Z"))).toEqual({
      weekday: 1,
      range: { start: "08:00", end: "16:00" },
    });
    expect(workingHoursOnStartDay(hours, at("2030-01-12T10:00:00Z"))).toEqual({
      weekday: 6,
      range: null,
    });
  });
});
