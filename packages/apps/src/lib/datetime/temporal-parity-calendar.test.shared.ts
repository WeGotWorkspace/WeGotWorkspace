/**
 * Shared by temporal-parity-calendar-{native,polyfill}.browser.test.ts: Calendar's own
 * recurrence expansion and zone conversion, run on whichever Temporal the module picked.
 * Both test files must match one stored snapshot, so the two paths give the same answers.
 * Each browser test file gets its own page, so each loads the modules afresh.
 */
import type { CalendarEventsMap, CalendarRecurrenceRule } from "@/lib/calendar-engine";

export const CALENDAR_PARITY_SNAPSHOT = "./__snapshots__/temporal-parity-calendar.txt";

/** Loads the Calendar modules. Call it after deciding whether the native Temporal is visible. */
export async function loadCalendarCode() {
  return {
    temporal: await import("./temporal"),
    engine: await import("@/lib/calendar-engine"),
    display: await import("@/lib/calendar-elements/utils/event-display-time"),
  };
}

type CalendarCode = Awaited<ReturnType<typeof loadCalendarCode>>;

function recurrenceRules(T: CalendarCode["temporal"]["Temporal"]): CalendarRecurrenceRule[] {
  return [
    { freq: "WEEKLY", interval: 1, byDay: [{ day: "SU" }, { day: "WE" }] },
    { freq: "MONTHLY", interval: 1, byDay: [{ day: "SU", ordinal: -1 }] },
    { freq: "MONTHLY", interval: 1, byMonthDay: [31] },
    { freq: "YEARLY", interval: 1, count: 6 },
    { freq: "DAILY", interval: 1, until: T.PlainDateTime.from("2026-11-03T23:59:59") },
  ];
}

const EVENT_ZONES = ["Europe/Amsterdam", "America/New_York"];
const DISPLAY_ZONES = ["Europe/Amsterdam", "Australia/Lord_Howe", "America/Sao_Paulo"];

/** Series that start on 29 February at 02:30 (a DST gap time), expanded over 2026. */
export function calendarParityResults({ temporal, engine, display }: CalendarCode): string {
  const T = temporal.Temporal;
  const events: CalendarEventsMap = new Map(
    recurrenceRules(T).map((recurrenceRule, index) => [
      `series-${index}`,
      {
        eventId: `series-${index}`,
        data: {
          summary: recurrenceRule.freq,
          start: T.PlainDateTime.from("2024-02-29T02:30:00"),
          end: T.PlainDateTime.from("2024-02-29T03:15:00"),
          timeZone: engine.toIANATimeZone(EVENT_ZONES[index % EVENT_ZONES.length]) ?? undefined,
          recurrenceRule,
          exclusionDates: new Set(["20260329T023000"]),
        },
      },
    ]),
  );
  const rendered = engine.expandEvents(events, {
    start: T.PlainDateTime.from("2026-01-01T00:00:00"),
    end: T.PlainDateTime.from("2027-01-01T00:00:00"),
  });
  const lines: string[] = [];
  for (const [key, occurrence] of rendered) {
    const { start, end, timeZone } = occurrence.data;
    const wallStart = T.PlainDateTime.from(start.toString());
    for (const zone of DISPLAY_ZONES) {
      const shown = display.eventOccurrenceInDisplayZone(wallStart, { timeZone }, zone);
      const back = display.displayOccurrenceInEventZone(shown, { timeZone }, zone);
      lines.push(`${key} in ${zone}: ${shown} → ${back} – ${end}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
