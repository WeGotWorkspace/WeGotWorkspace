import {
  createWorkspaceSource,
  mocksInBuild,
  mocksNotInBuild,
} from "@/lib/api/create-workspace-source";
import { createMockCalendarWorkingHoursOperations } from "@/lib/api/mock/calendar-working-hours";
import {
  createWgwCalendarWorkingHoursOperations,
  type CalendarWorkingHoursOperations,
} from "@/lib/api/wgw/calendar-working-hours";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { crossTabTopic } from "@/lib/offline/core/cross-tab-topic";

let mockOperations: CalendarWorkingHoursOperations | null = null;

/** Live REST with an API; one in-memory mock per page otherwise, so a save survives navigation. */
export function defaultCalendarWorkingHoursOperations(): CalendarWorkingHoursOperations {
  return createWorkspaceSource<CalendarWorkingHoursOperations>({
    isLive: wgwLiveApiEnabled(),
    createLiveSource: createWgwCalendarWorkingHoursOperations,
    createMockSource: mocksInBuild
      ? () => (mockOperations ??= createMockCalendarWorkingHoursOperations())
      : mocksNotInBuild,
  });
}

type CalendarWorkingHoursSavedMessage = { type: "calendar-working-hours-saved" };

function isSavedMessage(value: unknown): value is CalendarWorkingHoursSavedMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "calendar-working-hours-saved"
  );
}

/** A save in one tab tells the other open tabs to re-read (there is no push for settings). */
export const calendarWorkingHoursSavedTopic = crossTabTopic(
  "wgw.settings.calendar-working-hours",
  isSavedMessage,
);
