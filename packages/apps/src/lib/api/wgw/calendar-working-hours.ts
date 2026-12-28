import { wgwErrorMessageFromBody, wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  CalendarWorkingHours,
  CalendarWorkingHoursUpdate,
} from "@wgw/openapi-types/calendars-types";

/**
 * The caller's working hours (#2933). One REST resource, read fresh when the settings pane
 * opens: no push, no `/changes`, no cache. Errors carry the HTTP status.
 */
const PATH = "/calendars/working-hours";

export type CalendarWorkingHoursOperations = {
  load: () => Promise<CalendarWorkingHours>;
  save: (update: CalendarWorkingHoursUpdate) => Promise<CalendarWorkingHours>;
};

async function readWorkingHours(res: Response, method: string): Promise<CalendarWorkingHours> {
  if (!res.ok) {
    const detail = wgwErrorMessageFromBody(await res.text(), res.status, res.statusText);
    throw new WgwRequestError(`${method} ${PATH} failed (${res.status}): ${detail}`, res.status);
  }
  return (await wgwReadJson(res)) as CalendarWorkingHours;
}

export function createWgwCalendarWorkingHoursOperations(): CalendarWorkingHoursOperations {
  return {
    load: async () => readWorkingHours(await wgwFetch(PATH), "GET"),
    save: async (update) =>
      readWorkingHours(
        await wgwFetch(PATH, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(update),
        }),
        "PUT",
      ),
  };
}
