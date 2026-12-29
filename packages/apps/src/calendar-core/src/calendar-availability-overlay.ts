import { Temporal } from "@/lib/datetime/temporal";
import {
  toIANATimeZone,
  UTC_TIMEZONE,
  type CalendarEvent,
  type CalendarEventsMap,
  type IANATimeZone,
} from "@/lib/calendar-engine";
import { isInstantOrOffset, localToPlainDateTime } from "@/lib/jmap-client/mapping/datetime";
import type { JmapBusyPeriod, JmapTeamMember } from "@/lib/jmap-client/availability/types";
import {
  addUtcWeeks,
  utcWeekToWire,
  type UtcWeekStart,
} from "@/lib/jmap-client/availability/availability-weeks";
import type { CalendarBackdrop } from "@/lib/calendar-elements/types/TimeLine";
import { offHoursWindows } from "@/calendar-core/src/calendar-working-hours";
import {
  AVAILABILITY_OVERLAY_KIND,
  availabilityCalendarId,
  availabilityOverlayKey,
} from "@/lib/calendar/calendar-render-overlay";
import {
  avatarColorForUserId,
  USER_AVATAR_COLORS,
  type UserAvatarColor,
} from "@/user-avatar/src/user-avatar-color";

/** Same hex as `--user-avatar-*`, so a teammate's blocks match their avatar. */
const AVATAR_HEX: Record<UserAvatarColor, string> = {
  amber: "#f59e0b",
  cyan: "#06b6d4",
  orange: "#f97316",
  violet: "#8b5cf6",
  rose: "#f43f5e",
  lime: "#84cc16",
  teal: "#14b8a6",
  sky: "#0ea5e9",
};

/** Each teammate's colour in Team availability, resolved over the whole list. */
export type AvailabilityColors = ReadonlyMap<string, UserAvatarColor>;

/**
 * Distinct colours for the Team availability list. Usernames are walked in
 * sorted order, so list order, filters and ticks never recolour anyone. Each
 * keeps their avatar colour while it is free, else takes the next free colour
 * in palette order. Colours repeat only once all of them are taken. Pass the
 * whole list, ticked or not.
 */
export function resolveAvailabilityColors(
  usernames: Iterable<string>,
): Map<string, UserAvatarColor> {
  const sorted = [...new Set(usernames)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const taken = new Set<UserAvatarColor>();
  const colors = new Map<string, UserAvatarColor>();
  for (const username of sorted) {
    const own = avatarColorForUserId(username);
    let color = own;
    if (taken.size < USER_AVATAR_COLORS.length) {
      const first = USER_AVATAR_COLORS.indexOf(own);
      for (let step = 0; step < USER_AVATAR_COLORS.length; step += 1) {
        const candidate = USER_AVATAR_COLORS[(first + step) % USER_AVATAR_COLORS.length]!;
        if (!taken.has(candidate)) {
          color = candidate;
          break;
        }
      }
    }
    taken.add(color);
    colors.set(username, color);
  }
  return colors;
}

/** A teammate's resolved colour; their avatar colour when not in the list. */
export function availabilityColorToken(
  username: string,
  colors?: AvailabilityColors,
): UserAvatarColor {
  return colors?.get(username) ?? avatarColorForUserId(username);
}

/** The hex of a teammate's resolved colour, for checkboxes and blocks. */
export function availabilityColor(username: string, colors?: AvailabilityColors): string {
  return AVATAR_HEX[availabilityColorToken(username, colors)];
}

/** When a busy period happens, read the way the grid draws it. */
export type AvailabilityPeriodTiming = {
  /** Wall-clock start; midnight for all-day periods. */
  start: Temporal.PlainDateTime;
  duration: Temporal.Duration;
  allDay: boolean;
  /** IANA zone, `UTC` for a `…Z` start, or null when floating (also for unknown TZIDs). */
  timeZone: IANATimeZone | null;
};

/**
 * One reading of a period's time for the grid and the popover, so they never
 * disagree. A zone `toIANATimeZone` doesn't know (an Outlook-style TZID) is
 * read as floating, like the server's calculator does. Null when the start or
 * duration doesn't parse; such a period isn't drawn.
 */
export function availabilityPeriodTiming(period: JmapBusyPeriod): AvailabilityPeriodTiming | null {
  let start: Temporal.PlainDateTime;
  let duration: Temporal.Duration;
  try {
    start = localToPlainDateTime(period.start);
    duration = Temporal.Duration.from(period.duration);
  } catch {
    return null;
  }
  const allDay = period.showWithoutTime === true;
  // A `…Z` start is an instant: pin it to UTC so the views convert it like any zoned event.
  const timeZone = allDay
    ? null
    : period.timeZone
      ? toIANATimeZone(period.timeZone)
      : isInstantOrOffset(period.start.trim())
        ? UTC_TIMEZONE
        : null;
  return {
    start: allDay ? start.with({ hour: 0, minute: 0, second: 0 }) : start,
    duration,
    allDay,
    timeZone,
  };
}

/**
 * One read-only grid event for a busy period. Periods keep their own zone,
 * so the views convert them like normal events. All-day periods cover their
 * dates in the viewer's zone, like all-day events.
 */
export function availabilityPeriodEvent(
  username: string,
  index: number,
  period: JmapBusyPeriod,
  busyLabel: string,
  colors?: AvailabilityColors,
): CalendarEvent | null {
  const timing = availabilityPeriodTiming(period);
  if (!timing) return null;
  const { start, duration, allDay, timeZone } = timing;
  // Untitled periods read "Busy", so every block has an accessible name.
  const title = period.title?.trim() || busyLabel;
  const location = period.location?.trim() ?? "";
  return {
    overlayKind: AVAILABILITY_OVERLAY_KIND,
    calendarId: availabilityCalendarId(username),
    eventId: availabilityOverlayKey(username, index),
    data: {
      start,
      allDay,
      ...(timeZone ? { timeZone } : {}),
      summary: title,
      ...(location ? { location } : {}),
      color: availabilityColor(username, colors),
      duration,
    },
  };
}

/** Grid events for every shown teammate, keyed `availability:{username}#{index}`. */
export function buildAvailabilityOverlayEvents(
  periodsByUser: ReadonlyMap<string, readonly JmapBusyPeriod[]>,
  busyLabel: string,
  colors?: AvailabilityColors,
): CalendarEventsMap {
  const events: CalendarEventsMap = new Map();
  for (const [username, periods] of periodsByUser) {
    periods.forEach((period, index) => {
      const event = availabilityPeriodEvent(username, index, period, busyLabel, colors);
      if (event) events.set(availabilityOverlayKey(username, index), event);
    });
  }
  return events;
}

/**
 * Each shown teammate's time off work across the visible UTC weeks, as grid backdrops in their
 * colour (#2933 follow-up). A teammate without working hours gets none: their time is not
 * marked off. Your own row is never shaded, even when ticked: the grid is already yours. Busy blocks
 * still draw on top, so the backdrop only reads where they have no events.
 */
export function buildAvailabilityOffHours(
  members: readonly JmapTeamMember[] | null,
  shown: readonly string[],
  weeks: readonly UtcWeekStart[],
  colors?: AvailabilityColors,
): CalendarBackdrop[] {
  if (!members || shown.length === 0 || weeks.length === 0) return [];
  const sorted = [...weeks].sort();
  const from = Temporal.Instant.from(utcWeekToWire(sorted[0]!));
  const to = Temporal.Instant.from(utcWeekToWire(addUtcWeeks(sorted.at(-1)!, 1)));
  const shownSet = new Set(shown);
  const backdrops: CalendarBackdrop[] = [];
  for (const member of members) {
    if (member.isSelf || !shownSet.has(member.id) || !member.workingHours) continue;
    const color = availabilityColor(member.id, colors);
    offHoursWindows(member.workingHours, from, to).forEach((window, index) => {
      backdrops.push({ key: `${member.id}#off${index}`, ...window, color });
    });
  }
  return backdrops;
}
