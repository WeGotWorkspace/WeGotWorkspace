import { loadCalendarSetting, saveCalendarSetting } from "@/lib/api/wgw/calendar-settings-jmap";
import type {
  CalendarAvailabilitySettings,
  CalendarAvailabilitySettingsUpdate,
} from "@wgw/openapi-types/calendars-types";

/**
 * The owner's Team availability settings (#1912): the JMAP singleton
 * `AvailabilitySettings` (#3228), read when the settings pane opens. `calendars`
 * in a save lists the changed rows only, as the REST `PUT` took them.
 */
export type CalendarAvailabilitySettingsOperations = {
  load: () => Promise<CalendarAvailabilitySettings>;
  save: (update: CalendarAvailabilitySettingsUpdate) => Promise<CalendarAvailabilitySettings>;
};

export function getCalendarAvailabilitySettingsLive(): Promise<CalendarAvailabilitySettings> {
  return loadCalendarSetting<CalendarAvailabilitySettings>("AvailabilitySettings");
}

export function putCalendarAvailabilitySettingsLive(
  update: CalendarAvailabilitySettingsUpdate,
): Promise<CalendarAvailabilitySettings> {
  return saveCalendarSetting<CalendarAvailabilitySettings>("AvailabilitySettings", update);
}

export function createWgwCalendarAvailabilitySettingsOperations(): CalendarAvailabilitySettingsOperations {
  return {
    load: getCalendarAvailabilitySettingsLive,
    save: putCalendarAvailabilitySettingsLive,
  };
}
