import { useAppToast } from "@/hooks/use-app-toast";
import type { CalendarAvailabilitySettingsOperations } from "@/lib/api/wgw/calendar-availability";
import {
  calendarAvailabilityToForm,
  calendarAvailabilityUpdateFromForm,
  type CalendarAvailabilityFormValues,
} from "@/settings-core/src/settings-calendar-availability-form";
import { calendarAvailabilityLabels as labels } from "@/settings-core/src/settings-calendar-availability-labels";
import {
  calendarAvailabilitySavedTopic,
  defaultCalendarAvailabilitySettingsOperations,
} from "@/settings-core/src/settings-calendar-availability-source";
import {
  useServerSettingsForm,
  type ServerSettingsFormController,
} from "@/settings-core/src/use-server-settings-form";
import type { ServerSettingsPhase } from "@/lib/server-settings-load";
import type { CalendarAvailabilitySettings } from "@wgw/openapi-types/calendars-types";

export const CALENDAR_AVAILABILITY_SLICE = {
  panelId: "calendar",
  sliceId: "calendar-availability",
} as const;

export type CalendarAvailabilityPhase = ServerSettingsPhase;

export type SettingsCalendarAvailabilityController = ServerSettingsFormController<
  CalendarAvailabilitySettings,
  CalendarAvailabilityFormValues
>;

const DEFAULT_VALUES: CalendarAvailabilityFormValues = { enabled: false, calendars: [] };

/**
 * Server-side Team availability settings (#1912), on the shared server-settings form: read fresh
 * when the pane opens, saved as the user changes them. Turning sharing on or off is the one change
 * people want confirmed; calendar choices stay quiet.
 */
export function useSettingsCalendarAvailability(
  operations: CalendarAvailabilitySettingsOperations = defaultCalendarAvailabilitySettingsOperations(),
): SettingsCalendarAvailabilityController {
  const { showSuccess } = useAppToast();
  return useServerSettingsForm({
    operations,
    defaultValues: DEFAULT_VALUES,
    toForm: calendarAvailabilityToForm,
    updateFromForm: calendarAvailabilityUpdateFromForm,
    slice: CALENDAR_AVAILABILITY_SLICE,
    savedTopic: calendarAvailabilitySavedTopic,
    savedMessage: { type: "calendar-availability-saved" },
    labels,
    liveSource: "CalendarSettings",
    onSaved: (saved, before) => {
      if (saved.enabled !== before.enabled) {
        showSuccess(saved.enabled ? labels.sharingOn : labels.sharingOff);
      }
    },
  });
}
