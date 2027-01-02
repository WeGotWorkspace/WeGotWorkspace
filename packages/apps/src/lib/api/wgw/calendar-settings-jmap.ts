import {
  CALENDAR_SETTINGS_CAPABILITY,
  SETTINGS_SINGLETON_ID,
  calendarExtrasCall,
  setErrorToRequestError,
} from "@/lib/api/wgw/calendar-extras-jmap";
import type { JmapSetError } from "@/lib/jmap-client/core/types";

/** The calendar settings singletons (#3228); each has the one id `singleton`. */
export type CalendarSettingType = "WorkingHours" | "AvailabilitySettings" | "CalendarReplyMailbox";

function withoutId<T>(object: unknown): T {
  const { id: _id, ...rest } = (object ?? {}) as Record<string, unknown>;
  return rest as T;
}

/** `<Type>/get` of the singleton, without its `id`: the body the REST `GET` returned. */
export async function loadCalendarSetting<T>(type: CalendarSettingType): Promise<T> {
  const response = await calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${type}/get`, {
    ids: [SETTINGS_SINGLETON_ID],
  });
  return withoutId<T>(Array.isArray(response.list) ? response.list[0] : null);
}

/**
 * `<Type>/set` update of the singleton: `patch` is what the REST `PUT` took. Returns
 * the singleton after the write. A refusal throws with the REST status and code.
 */
export async function saveCalendarSetting<T>(
  type: CalendarSettingType,
  patch: Record<string, unknown>,
  failure: (setError: JmapSetError) => Error = (setError) =>
    setErrorToRequestError(setError, `Could not save ${type}`),
): Promise<T> {
  const response = await calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, `${type}/set`, {
    update: { [SETTINGS_SINGLETON_ID]: patch },
  });
  const refused = (response.notUpdated as Record<string, JmapSetError> | null | undefined)?.[
    SETTINGS_SINGLETON_ID
  ];
  if (refused) throw failure(refused);
  return withoutId<T>((response.updated as Record<string, unknown>)[SETTINGS_SINGLETON_ID]);
}
