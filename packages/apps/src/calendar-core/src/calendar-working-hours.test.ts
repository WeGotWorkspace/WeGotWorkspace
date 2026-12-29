import { Temporal } from "@/lib/datetime/temporal";
import { describe, expect, it } from "vitest";
import {
  offHoursWindows,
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

describe("offHoursWindows", () => {
  const amsterdam = { timeZone: "Europe/Amsterdam", days: weekdays("09:00", "17:00") };
  const iso = (windows: { start: Temporal.Instant; end: Temporal.Instant }[]) =>
    windows.map((window) => [window.start.toString(), window.end.toString()]);

  it("returns the gaps between working days, in the teammate's zone", () => {
    // Monday 2030-01-07 00:00Z to Wednesday 00:00Z; Amsterdam is UTC+1.
    expect(
      iso(offHoursWindows(amsterdam, at("2030-01-07T00:00:00Z"), at("2030-01-09T00:00:00Z"))),
    ).toEqual([
      ["2030-01-07T00:00:00Z", "2030-01-07T08:00:00Z"],
      ["2030-01-07T16:00:00Z", "2030-01-08T08:00:00Z"],
      ["2030-01-08T16:00:00Z", "2030-01-09T00:00:00Z"],
    ]);
  });

  it("keeps a day without hours off as a whole", () => {
    // Friday 17:00 local to Monday 09:00 local is one stretch.
    expect(
      iso(offHoursWindows(amsterdam, at("2030-01-11T12:00:00Z"), at("2030-01-14T12:00:00Z"))),
    ).toEqual([["2030-01-11T16:00:00Z", "2030-01-14T08:00:00Z"]]);
  });

  it("holds local hours across the DST change", () => {
    // Monday 2030-04-01 is UTC+2: the day starts at 07:00Z.
    const [first] = offHoursWindows(
      amsterdam,
      at("2030-04-01T00:00:00Z"),
      at("2030-04-02T00:00:00Z"),
    );
    expect(first?.end.toString()).toBe("2030-04-01T07:00:00Z");
  });

  it("gives nothing for an unknown zone or an empty range", () => {
    const broken = { timeZone: "Not/AZone", days: weekdays("09:00", "17:00") };
    expect(offHoursWindows(broken, at("2030-01-07T00:00:00Z"), at("2030-01-08T00:00:00Z"))).toEqual(
      [],
    );
    expect(
      offHoursWindows(amsterdam, at("2030-01-08T00:00:00Z"), at("2030-01-07T00:00:00Z")),
    ).toEqual([]);
  });
});
