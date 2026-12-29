import { Temporal } from "@/lib/datetime/temporal";
import type { CalendarEvent, CalendarEventsMap } from "@/lib/calendar-engine";
import { BIRTHDAY_OVERLAY_KIND, birthdayOverlayKey } from "@/lib/calendar/calendar-render-overlay";
import {
  birthdayOccurrences,
  birthdayTitle,
  BIRTHDAYS_COLOR,
  type BirthdayOccurrence,
  type ContactBirthday,
} from "@/lib/contacts-birthdays/contact-birthdays";

/** The Birthdays calendar's fixed color (one of the calendar swatches). */
export const BIRTHDAYS_CALENDAR_COLOR = BIRTHDAYS_COLOR;

/** Days painted before and after the visible range, so swipes and the month grid's edges are filled. */
const RANGE_MARGIN_DAYS = 45;

const ALL_DAY = Temporal.Duration.from({ days: 1 });

export type BirthdayOverlayMarker = {
  key: string;
  title: string;
  occurrence: BirthdayOccurrence;
  event: CalendarEvent;
};

export type BirthdayOverlayModel = {
  events: CalendarEventsMap;
  markers: BirthdayOverlayMarker[];
};

export const EMPTY_BIRTHDAY_OVERLAY: BirthdayOverlayModel = { events: new Map(), markers: [] };

export function mapBirthdayToOverlayMarker(
  occurrence: BirthdayOccurrence,
  calendarName: string,
): BirthdayOverlayMarker {
  const key = birthdayOverlayKey(occurrence.date.toString(), occurrence.birthday.cardId);
  const title = birthdayTitle(occurrence);
  return {
    key,
    title,
    occurrence,
    event: {
      overlayKind: BIRTHDAY_OVERLAY_KIND,
      overlayLabel: calendarName,
      eventId: key,
      data: {
        start: occurrence.date.toPlainDateTime({ hour: 0, minute: 0 }),
        allDay: true,
        summary: title,
        color: BIRTHDAYS_CALENDAR_COLOR,
        duration: ALL_DAY,
      },
    },
  };
}

/**
 * The Birthdays calendar for a visible range: one render-only all-day row per birthday in the
 * range plus a margin. Never a recurrence rule, so the engine only holds what can be seen.
 */
export function buildBirthdayOverlay(
  birthdays: readonly ContactBirthday[],
  range: { start: Temporal.PlainDate; end: Temporal.PlainDate },
  calendarName = "Birthdays",
): BirthdayOverlayModel {
  if (birthdays.length === 0) return EMPTY_BIRTHDAY_OVERLAY;
  const start = range.start.subtract({ days: RANGE_MARGIN_DAYS });
  const end = range.end.add({ days: RANGE_MARGIN_DAYS });
  const markers = birthdayOccurrences(birthdays, start, end).map((occurrence) =>
    mapBirthdayToOverlayMarker(occurrence, calendarName),
  );
  return { events: new Map(markers.map((marker) => [marker.key, marker.event])), markers };
}

/** "Thursday 10 December" in the user's locale. */
export function formatBirthdayWhen(date: Temporal.PlainDate, locale: string): string {
  return date.toLocaleString(locale, { weekday: "long", day: "numeric", month: "long" });
}
