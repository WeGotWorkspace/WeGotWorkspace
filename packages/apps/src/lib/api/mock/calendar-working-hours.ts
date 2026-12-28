import type { CalendarWorkingHoursOperations } from "@/lib/api/wgw/calendar-working-hours";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { CalendarWorkingHours } from "@wgw/openapi-types/calendars-types";

/** What the server returns for someone who never saved: off, Monday to Friday 09:00–17:00. */
export function mockCalendarWorkingHours(
  overrides: Partial<CalendarWorkingHours> = {},
): CalendarWorkingHours {
  return {
    enabled: false,
    timeZone: null,
    days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
    ...overrides,
  };
}

function unprocessable(description: string): WgwRequestError {
  return new WgwRequestError(`PUT /calendars/working-hours failed (422): ${description}`, 422);
}

/**
 * In-memory stand-in for `GET|PUT /api/v1/calendars/working-hours`, with the server's 422 rules:
 * on without a timezone, a day that does not end after it starts, or a weekday twice writes nothing.
 */
export function createMockCalendarWorkingHoursOperations(
  seed: CalendarWorkingHours = mockCalendarWorkingHours(),
): CalendarWorkingHoursOperations {
  let state = structuredClone(seed);
  return {
    load: async () => structuredClone(state),
    save: async (update) => {
      const next: CalendarWorkingHours = {
        enabled: update.enabled ?? state.enabled,
        timeZone: update.timeZone === undefined ? state.timeZone : update.timeZone,
        days: update.days ? [...update.days].sort((a, b) => a.day - b.day) : state.days,
      };
      if (next.enabled && !next.timeZone) throw unprocessable("Working hours need a timeZone");
      if (new Set(next.days.map((day) => day.day)).size !== next.days.length) {
        throw unprocessable("Each weekday can be listed once");
      }
      if (next.days.some((day) => day.start >= day.end)) {
        throw unprocessable("A working day must end after it starts");
      }
      state = next;
      return structuredClone(state);
    },
  };
}
