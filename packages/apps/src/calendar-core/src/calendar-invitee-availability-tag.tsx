import {
  periodInstants,
  type InviteeAvailability,
  type TeamAvailabilityPeriod,
} from "@/calendar-core/src/calendar-invitee-availability";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { workingHoursOnStartDay } from "@/calendar-core/src/calendar-working-hours";
import { calendarWeekdayLabel, formatTimeZoneLabel } from "@/lib/calendar-display-prefs";

/** "10:00 – 11:00 · Design review" or "All day · Vacation", in the viewer's zone. */
export function formatAvailabilityOverlap(
  period: TeamAvailabilityPeriod,
  options: { labels: CalendarUILabels; locale: string; timeZone: string },
): string {
  const { labels, locale, timeZone } = options;
  let when = labels.eventAttendeesAvailabilityAllDay;
  if (!period.showWithoutTime) {
    const { start, end } = periodInstants(period, timeZone);
    const format = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    });
    when = format.formatRange(new Date(start.epochMilliseconds), new Date(end.epochMilliseconds));
  }
  const title = period.title?.trim() || labels.eventAttendeesAvailabilityBusyUntitled;
  return `${when} · ${title}`;
}

/**
 * Tooltip rows for a busy invitee (#1614), or `null` when there is nothing to warn about
 * (free, or no availability for this person). Free invitees keep a plain participant tag.
 */
export function inviteeBusyRows(
  availability: InviteeAvailability | undefined,
  options: { labels: CalendarUILabels; locale: string; timeZone: string },
): string[] | null {
  if (availability?.status !== "busy") return null;
  return availability.overlaps.map((period) => formatAvailabilityOverlap(period, options));
}

/** What the tag warns about: a heading ("Busy at this time") and the rows under it. */
export type InviteeAvailabilityWarning = { title: string; rows: string[] };

function formatTime(time: string, locale: string): string {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2000, 0, 3, hour, minute)));
}

/**
 * The tag's warning for one invitee, or `null` when there is nothing to warn about. Busy lists
 * the overlaps (#1614). Outside working hours (#2933) says the teammate's hours on the day the
 * event starts, in their zone, or that it is their day off.
 */
export function inviteeAvailabilityWarning(
  availability: InviteeAvailability | undefined,
  options: { labels: CalendarUILabels; locale: string; timeZone: string },
): InviteeAvailabilityWarning | null {
  const { labels, locale } = options;
  if (availability?.status === "busy") {
    return {
      title: labels.eventAttendeesAvailabilityBusyWith,
      rows: inviteeBusyRows(availability, options) ?? [],
    };
  }
  if (availability?.status !== "outside-hours") return null;
  const hours = availability.workingHours;
  const { weekday, range } = workingHoursOnStartDay(hours, availability.eventStart);
  const end = range?.end === "24:00" ? "00:00" : range?.end;
  const row = range
    ? labels.eventAttendeesAvailabilityWorks(
        `${formatTime(range.start, locale)} – ${formatTime(end ?? "00:00", locale)}`,
        formatTimeZoneLabel(hours.timeZone, locale),
      )
    : labels.eventAttendeesAvailabilityDayOff(calendarWeekdayLabel(weekday, locale));
  return { title: labels.eventAttendeesAvailabilityOutsideHours, rows: [row] };
}

/** Warning participant tag tooltip: RSVP status, the warning's heading, then its rows. */
export function CalendarInviteeBusyTooltip({
  rsvpLabel,
  warning,
}: {
  rsvpLabel: string;
  warning: InviteeAvailabilityWarning;
}) {
  const rows = warning.rows;
  return (
    <div className="calendar-invitee-busy-tooltip">
      <p>{rsvpLabel}</p>
      <p className="calendar-invitee-busy-tooltip__title">{warning.title}</p>
      <ul>
        {rows.map((row, index) => (
          <li key={`${index}:${row}`}>{row}</li>
        ))}
      </ul>
    </div>
  );
}
