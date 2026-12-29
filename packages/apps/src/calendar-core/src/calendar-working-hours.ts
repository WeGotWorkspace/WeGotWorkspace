import { Temporal } from "@/lib/datetime/temporal";
import type { CalendarAvailabilityTeamMemberWorkingHours } from "@wgw/openapi-types/calendars-types";

/** A teammate's working hours as `TeamMember/get` lists them (#2933). */
export type TeammateWorkingHours = CalendarAvailabilityTeamMemberWorkingHours;

export type TimeWindow = { start: Temporal.Instant; end: Temporal.Instant };

function wallTime(date: Temporal.PlainDate, time: string, zone: string): Temporal.Instant {
  if (time === "24:00") return date.add({ days: 1 }).toZonedDateTime(zone).toInstant();
  return date.toPlainDateTime(Temporal.PlainTime.from(time)).toZonedDateTime(zone).toInstant();
}

/** Working windows of every local day from `first` to `last`, merged where they meet. */
function workingWindows(
  hours: TeammateWorkingHours,
  first: Temporal.PlainDate,
  last: Temporal.PlainDate,
): TimeWindow[] {
  const byDay = new Map(hours.days.map((day) => [day.day, day]));
  const windows: TimeWindow[] = [];
  for (
    let date = first;
    Temporal.PlainDate.compare(date, last) <= 0;
    date = date.add({ days: 1 })
  ) {
    const range = byDay.get(date.dayOfWeek);
    if (!range) continue;
    const start = wallTime(date, range.start, hours.timeZone);
    const end = wallTime(date, range.end, hours.timeZone);
    if (Temporal.Instant.compare(end, start) <= 0) continue;
    const previous = windows.at(-1);
    if (previous && Temporal.Instant.compare(start, previous.end) <= 0) {
      if (Temporal.Instant.compare(end, previous.end) > 0) previous.end = end;
    } else {
      windows.push({ start, end });
    }
  }
  return windows;
}

/**
 * True when the whole of [start, end) falls inside the teammate's working hours, read per local
 * day in their own zone (so the hours hold across DST). An unknown zone counts as inside: the tag
 * never warns on data it cannot read.
 */
export function withinWorkingHours(
  hours: TeammateWorkingHours,
  start: Temporal.Instant,
  end: Temporal.Instant,
): boolean {
  try {
    const first = start.toZonedDateTimeISO(hours.timeZone).toPlainDate().subtract({ days: 1 });
    const last = end.toZonedDateTimeISO(hours.timeZone).toPlainDate();
    return workingWindows(hours, first, last).some(
      (window) =>
        Temporal.Instant.compare(window.start, start) <= 0 &&
        Temporal.Instant.compare(window.end, end) >= 0,
    );
  } catch {
    return true;
  }
}

/**
 * The teammate's time off work inside [from, to): the gaps between their working windows, read
 * per local day in their own zone (#2933 follow-up, drawn on the Team availability grid). A day
 * without hours is off as a whole. An unknown zone gives none: never shade on data we cannot read.
 */
export function offHoursWindows(
  hours: TeammateWorkingHours,
  from: Temporal.Instant,
  to: Temporal.Instant,
): TimeWindow[] {
  if (Temporal.Instant.compare(to, from) <= 0) return [];
  let windows: TimeWindow[];
  try {
    const first = from.toZonedDateTimeISO(hours.timeZone).toPlainDate().subtract({ days: 1 });
    const last = to.toZonedDateTimeISO(hours.timeZone).toPlainDate();
    windows = workingWindows(hours, first, last);
  } catch {
    return [];
  }
  const gaps: TimeWindow[] = [];
  let cursor = from;
  for (const window of windows) {
    if (Temporal.Instant.compare(window.end, cursor) <= 0) continue;
    if (Temporal.Instant.compare(window.start, to) >= 0) break;
    if (Temporal.Instant.compare(window.start, cursor) > 0) {
      gaps.push({ start: cursor, end: window.start });
    }
    cursor = window.end;
  }
  if (Temporal.Instant.compare(cursor, to) < 0) gaps.push({ start: cursor, end: to });
  return gaps;
}

/**
 * The ISO weekday the event starts on in the teammate's zone, and their hours that day (null on
 * a day off). For the tooltip: "Works 09:00 – 17:00" or "Not working on Saturday".
 */
export function workingHoursOnStartDay(
  hours: TeammateWorkingHours,
  start: Temporal.Instant,
): { weekday: number; range: { start: string; end: string } | null } {
  let weekday: number;
  try {
    weekday = start.toZonedDateTimeISO(hours.timeZone).dayOfWeek;
  } catch {
    weekday = start.toZonedDateTimeISO("UTC").dayOfWeek;
  }
  const range = hours.days.find((day) => day.day === weekday);
  return { weekday, range: range ? { start: range.start, end: range.end } : null };
}
