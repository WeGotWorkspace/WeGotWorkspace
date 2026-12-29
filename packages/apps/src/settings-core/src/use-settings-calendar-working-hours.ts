import type { CalendarWorkingHoursOperations } from "@/lib/api/wgw/calendar-working-hours";
import {
  calendarWorkingHoursToForm,
  calendarWorkingHoursUpdateFromForm,
  type CalendarWorkingHoursFormValues,
} from "@/settings-core/src/settings-calendar-working-hours-form";
import { calendarWorkingHoursLabels as labels } from "@/settings-core/src/settings-calendar-working-hours-labels";
import {
  calendarWorkingHoursSavedTopic,
  defaultCalendarWorkingHoursOperations,
} from "@/settings-core/src/settings-calendar-working-hours-source";
import {
  useServerSettingsForm,
  type ServerSettingsFormController,
} from "@/settings-core/src/use-server-settings-form";
import type { CalendarWorkingHours } from "@wgw/openapi-types/calendars-types";

export const CALENDAR_WORKING_HOURS_SLICE = {
  panelId: "calendar",
  sliceId: "calendar-working-hours",
} as const;

export type SettingsCalendarWorkingHoursController = ServerSettingsFormController<
  CalendarWorkingHours,
  CalendarWorkingHoursFormValues
>;

const DEFAULT_VALUES: CalendarWorkingHoursFormValues = { enabled: false, timeZone: "", days: [] };

/** Working hours (#2933) on the shared server-settings form: read fresh, saved as they change. */
export function useSettingsCalendarWorkingHours(
  operations: CalendarWorkingHoursOperations = defaultCalendarWorkingHoursOperations(),
): SettingsCalendarWorkingHoursController {
  return useServerSettingsForm({
    operations,
    defaultValues: DEFAULT_VALUES,
    toForm: calendarWorkingHoursToForm,
    updateFromForm: calendarWorkingHoursUpdateFromForm,
    slice: CALENDAR_WORKING_HOURS_SLICE,
    savedTopic: calendarWorkingHoursSavedTopic,
    savedMessage: { type: "calendar-working-hours-saved" },
    labels,
    liveSource: "CalendarSettings",
  });
}
