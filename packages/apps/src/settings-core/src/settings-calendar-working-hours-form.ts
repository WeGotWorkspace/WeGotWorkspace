import { Temporal } from "@/lib/datetime/temporal";
import { readCalendarDisplayPrefs } from "@/lib/calendar-display-prefs";
import type {
  CalendarWorkingHours,
  CalendarWorkingHoursUpdate,
} from "@wgw/openapi-types/calendars-types";

/** ISO weekdays, 1 = Monday. */
export const WORKING_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

const DEFAULT_START = "09:00";
const DEFAULT_END = "17:00";
/** The server's end of day; a time field shows it as 00:00. */
const END_OF_DAY = "24:00";

export type WorkingHoursDayValues = { day: number; on: boolean; start: string; end: string };

export type CalendarWorkingHoursFormValues = {
  enabled: boolean;
  timeZone: string;
  /** All seven weekdays, Monday first. A day that is off keeps its times only until the next save; the server stores only the days that are on. */
  days: WorkingHoursDayValues[];
};

/** The calendar's display timezone (Settings → Calendar), else the device's. */
export function defaultWorkingHoursTimeZone(): string {
  return readCalendarDisplayPrefs().timeZone ?? Temporal.Now.timeZoneId();
}

export function calendarWorkingHoursToForm(
  settings: CalendarWorkingHours,
): CalendarWorkingHoursFormValues {
  const byDay = new Map(settings.days.map((day) => [day.day, day]));
  return {
    enabled: settings.enabled,
    timeZone: settings.timeZone ?? defaultWorkingHoursTimeZone(),
    days: WORKING_WEEKDAYS.map((day) => {
      const stored = byDay.get(day);
      return {
        day,
        on: stored !== undefined,
        start: stored?.start ?? DEFAULT_START,
        end: stored?.end ?? DEFAULT_END,
      };
    }),
  };
}

/** The whole model as a PUT body: the switch, the zone, and the days that are on. */
export function calendarWorkingHoursUpdateFromForm(
  _loaded: CalendarWorkingHours,
  values: CalendarWorkingHoursFormValues,
): CalendarWorkingHoursUpdate {
  return {
    enabled: values.enabled,
    timeZone: values.timeZone,
    days: values.days.filter((day) => day.on).map(({ day, start, end }) => ({ day, start, end })),
  };
}

/** What a time field shows for a stored time: `24:00` reads as `00:00`. */
export function workingTimeFieldValue(time: string): string {
  return time === END_OF_DAY ? "00:00" : time;
}

function minutes(time: string): number {
  const [hours, mins] = time.split(":").map(Number);
  return (hours ?? 0) * 60 + (mins ?? 0);
}

function timeOf(total: number): string {
  if (total >= 24 * 60) return END_OF_DAY;
  const hours = Math.floor(total / 60);
  return `${String(hours).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * A day after one of its times changed, kept valid for the server (the end after the start).
 * An end of 00:00 means the end of the day. A start that reaches the end pushes the end one
 * hour on (at most to the end of the day); an end at or before the start pulls the start one
 * hour back (at least to 00:00).
 */
export function withWorkingTime(
  day: WorkingHoursDayValues,
  edge: "start" | "end",
  time: string,
): WorkingHoursDayValues {
  if (edge === "start") {
    const start = Math.min(minutes(time), 24 * 60 - 15);
    const end = minutes(day.end);
    return { ...day, start: timeOf(start), end: end > start ? day.end : timeOf(start + 60) };
  }
  const end = time === "00:00" ? 24 * 60 : minutes(time);
  const start = minutes(day.start);
  return {
    ...day,
    end: timeOf(end),
    start: start < end ? day.start : timeOf(Math.max(0, end - 60)),
  };
}
