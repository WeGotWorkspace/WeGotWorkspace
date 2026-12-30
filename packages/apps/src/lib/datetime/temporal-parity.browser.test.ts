/**
 * The browser's built-in Temporal and `@js-temporal/polyfill` must give the same answers for
 * what Calendar does: zone conversions, DST gaps and overlaps, recurrence stepping (#3264).
 * Chromium and Firefox take the native path, Safari the polyfill; a difference would show
 * the same event at another time per browser.
 *
 * Runs in Chromium (the `browser` Vitest project), because Node has no native Temporal.
 * Each case runs against both implementations; the two result tables must be equal.
 * Calendar code itself is compared in temporal-parity-calendar-*.browser.test.ts.
 */
import { describe, expect, it } from "vitest";

import { nativeTemporal, PolyfillTemporal } from "./temporal";

type TemporalApi = typeof PolyfillTemporal;
type Results = Record<string, string>;

const ZONES = [
  "UTC",
  "Europe/Amsterdam",
  "Europe/London",
  "America/New_York",
  "America/Sao_Paulo", // DST abolished in 2019; midnight gap in 2018
  "America/St_Johns", // −03:30 / −02:30
  "Asia/Kolkata",
  "Asia/Kathmandu", // +05:45
  "Australia/Lord_Howe", // 30-minute DST
  "Pacific/Chatham", // +12:45 / +13:45
  "Pacific/Apia", // skipped 2011-12-30
  "Africa/Casablanca", // DST off during Ramadan
  "Asia/Tehran",
  "Pacific/Kiritimati", // +14:00
  "Etc/GMT+12",
] as const;

const INSTANTS = [
  "1970-01-01T00:00:00Z",
  "2011-12-30T10:00:00Z",
  "2018-11-04T03:00:00Z",
  "2024-02-29T12:00:00Z",
  "2026-03-08T06:59:59Z",
  "2026-03-08T07:00:00Z",
  "2026-03-29T00:59:59Z",
  "2026-03-29T01:00:00Z",
  "2026-04-04T15:00:00Z",
  "2026-10-25T00:30:00Z",
  "2026-10-25T01:30:00Z",
  "2026-11-01T05:30:00Z",
  "2026-11-01T06:30:00Z",
  "2026-12-31T23:59:59.999Z",
];

/** Wall clocks in a DST gap or overlap somewhere in ZONES, plus plain ones. */
const WALL_CLOCKS = [
  "2018-11-04T00:00:00",
  "2026-03-08T02:30:00",
  "2026-03-29T02:30:00",
  "2026-03-29T01:30:00",
  "2026-04-05T01:45:00",
  "2026-10-04T02:15:00",
  "2026-10-25T02:30:00",
  "2026-10-25T01:30:00",
  "2026-11-01T01:30:00",
  "2026-06-15T09:00:00",
];

const DAYS = ["2011-12-30", "2018-11-04", "2026-03-08", "2026-03-29", "2026-10-25", "2026-11-01"];

function attempt(run: () => string): string {
  try {
    return run();
  } catch (error) {
    return error instanceof RangeError ? "RangeError" : `throws ${String(error)}`;
  }
}

function timeZoneCases(T: TemporalApi): Results {
  const out: Results = {};
  for (const zone of ZONES) {
    for (const instant of INSTANTS) {
      out[`instant ${instant} in ${zone}`] = T.Instant.from(instant)
        .toZonedDateTimeISO(zone)
        .toString();
    }
    for (const wall of WALL_CLOCKS) {
      for (const disambiguation of ["compatible", "earlier", "later", "reject"] as const) {
        out[`wall ${wall} in ${zone} ${disambiguation}`] = attempt(() =>
          T.PlainDateTime.from(wall).toZonedDateTime(zone, { disambiguation }).toString(),
        );
      }
      const zoned = T.PlainDateTime.from(wall).toZonedDateTime(zone);
      out[`wall ${wall} in ${zone} → Amsterdam`] = zoned
        .withTimeZone("Europe/Amsterdam")
        .toPlainDateTime()
        .toString();
      out[`wall ${wall} in ${zone} +1 day / +24 h`] =
        `${zoned.add({ days: 1 }).toString()} / ${zoned.add({ hours: 24 }).toString()}`;
      out[`wall ${wall} in ${zone} next transition`] =
        zoned.getTimeZoneTransition("next")?.toString() ?? "none";
      out[`wall ${wall} in ${zone} previous transition`] =
        zoned.getTimeZoneTransition("previous")?.toString() ?? "none";
    }
    for (const day of DAYS) {
      const start = T.PlainDate.from(day).toZonedDateTime({ timeZone: zone });
      out[`day ${day} in ${zone}`] = `${start.toString()} ${start.startOfDay().hoursInDay}h`;
      const next = start.add({ days: 1 });
      out[`day ${day} in ${zone} until next`] =
        `${start.until(next, { largestUnit: "hours" }).toString()} ${start
          .until(next, { largestUnit: "days" })
          .toString()}`;
    }
  }
  return out;
}

function offsetCases(T: TemporalApi): Results {
  const out: Results = {};
  // The stored offset no longer matches the zone (rules changed, or a wrong offset on the wire).
  const inputs = [
    "2026-10-25T02:30:00+01:00[Europe/Amsterdam]",
    "2026-10-25T02:30:00+02:00[Europe/Amsterdam]",
    "2026-06-15T09:00:00+01:00[Europe/Amsterdam]",
    "2019-11-03T00:30:00-03:00[America/Sao_Paulo]",
  ];
  for (const input of inputs) {
    for (const offset of ["use", "prefer", "ignore", "reject"] as const) {
      out[`${input} offset ${offset}`] = attempt(() =>
        T.ZonedDateTime.from(input, { offset }).toString(),
      );
    }
  }
  return out;
}

function recurrenceCases(T: TemporalApi): Results {
  const out: Results = {};
  // Weekly at 09:30 Amsterdam across the March and October switches: wall clock stays, UTC moves.
  const weekly = T.ZonedDateTime.from("2026-03-02T09:30:00[Europe/Amsterdam]");
  for (let week = 0; week < 36; week += 1) {
    const occurrence = weekly.add({ weeks: week });
    out[`weekly ${week}`] = `${occurrence.toString()} ${occurrence.toInstant().toString()}`;
  }
  // Daily at 01:30 New York over the November overlap and 02:30 over the March gap.
  for (const start of ["2026-10-29T01:30:00", "2026-03-06T02:30:00"]) {
    const daily = T.PlainDateTime.from(start);
    for (let day = 0; day < 5; day += 1) {
      out[`daily ${start} +${day}`] = daily
        .add({ days: day })
        .toZonedDateTime("America/New_York")
        .toString();
    }
  }
  // Monthly on the 31st and yearly on 29 February: clamp, or reject.
  for (const [start, unit] of [
    ["2026-01-31", "months"],
    ["2024-02-29", "years"],
  ] as const) {
    const date = T.PlainDate.from(start);
    for (let step = 0; step < 13; step += 1) {
      out[`${unit} ${start} +${step}`] = `${date.add({ [unit]: step }).toString()} ${attempt(() =>
        date.add({ [unit]: step }, { overflow: "reject" }).toString(),
      )}`;
    }
  }
  // Durations across a DST day, relative to a zoned start.
  const relativeTo = T.ZonedDateTime.from("2026-10-24T12:00:00[Europe/Amsterdam]");
  const hours = T.Duration.from({ hours: 49 });
  out["49h rounded to days"] = hours.round({ largestUnit: "days", relativeTo }).toString();
  out["49h total days"] = String(hours.total({ unit: "days", relativeTo }));
  out["P1M total hours"] = String(T.Duration.from("P1M").total({ unit: "hours", relativeTo }));
  return out;
}

function calendarFieldCases(T: TemporalApi): Results {
  const out: Results = {};
  for (const start of ["2020-12-27", "2026-12-26", "2027-12-30"]) {
    let date = T.PlainDate.from(start);
    for (let day = 0; day < 10; day += 1) {
      out[`fields ${date.toString()}`] = [
        date.dayOfWeek,
        date.dayOfYear,
        date.weekOfYear,
        date.yearOfWeek,
        date.daysInMonth,
        date.inLeapYear,
      ].join(" ");
      date = date.add({ days: 1 });
    }
  }
  const dateTime = T.PlainDateTime.from("2026-07-04T13:37:29.987654321");
  out["toString minute"] = dateTime.toString({ smallestUnit: "minute" });
  out["round 15 min halfExpand"] = dateTime
    .round({ smallestUnit: "minute", roundingIncrement: 15 })
    .toString();
  out["round 30 min floor"] = dateTime
    .round({ smallestUnit: "minute", roundingIncrement: 30, roundingMode: "floor" })
    .toString();
  out["since largest days"] = dateTime
    .since(T.PlainDateTime.from("2026-01-01T00:00:00"), { largestUnit: "days" })
    .toString();
  out["epoch ms"] = String(
    T.Instant.fromEpochMilliseconds(1_767_225_600_000).toZonedDateTimeISO("Asia/Kathmandu"),
  );
  return out;
}

const SUITES = { timeZoneCases, offsetCases, recurrenceCases, calendarFieldCases };

function requireNative(): TemporalApi {
  const native = nativeTemporal();
  if (!native) throw new Error("This browser has no built-in Temporal: the comparison needs one.");
  return native;
}

describe("built-in Temporal vs @js-temporal/polyfill", () => {
  it("runs on a browser with a built-in Temporal that is not the polyfill", () => {
    expect(requireNative()).not.toBe(PolyfillTemporal);
  });

  for (const [name, suite] of Object.entries(SUITES)) {
    it(`${name}: same results`, () => {
      expect(suite(requireNative())).toEqual(suite(PolyfillTemporal));
    });
  }
});
