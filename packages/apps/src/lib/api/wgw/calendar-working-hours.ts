import { loadCalendarSetting, saveCalendarSetting } from "@/lib/api/wgw/calendar-settings-jmap";
import type {
  CalendarWorkingHours,
  CalendarWorkingHoursUpdate,
} from "@wgw/openapi-types/calendars-types";

/**
 * The caller's working hours (#2933): the JMAP singleton `WorkingHours` (#3228),
 * read when the settings pane opens. Errors carry the HTTP status the REST route had.
 */
export type CalendarWorkingHoursOperations = {
  load: () => Promise<CalendarWorkingHours>;
  save: (update: CalendarWorkingHoursUpdate) => Promise<CalendarWorkingHours>;
};

export function createWgwCalendarWorkingHoursOperations(): CalendarWorkingHoursOperations {
  return {
    load: () => loadCalendarSetting<CalendarWorkingHours>("WorkingHours"),
    save: (update) => saveCalendarSetting<CalendarWorkingHours>("WorkingHours", update),
  };
}
