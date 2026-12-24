import type { CalendarEventSelectionOrigin } from "@/calendar-core/src/calendar-event-preview";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { CalendarAvailabilityPopover } from "@/calendar-core/src/calendar-availability-popover";
import {
  resolveAvailabilityPreview,
  type AvailabilityPreview,
} from "@/calendar-core/src/calendar-availability-preview";
import {
  isBirthdayOverlayKey,
  parseAvailabilityOverlayKey,
  parseTaskDueOverlayKey,
} from "@/lib/calendar/calendar-render-overlay";
import { CalendarBirthdayPopover } from "@/calendar-core/src/calendar-birthday-popover";
import type { BirthdayOverlayMarker } from "@/calendar-core/src/calendar-birthday-overlay";
import { CalendarTaskDuePopover } from "@/calendar-core/src/calendar-task-due-popover";
import type { TaskDueOverlayMarker } from "@/calendar-core/src/calendar-task-due-overlay";
import type { TeamAvailabilityState } from "@/calendar-core/src/use-team-availability";

/** The read-only popover open for a render-only grid card. */
export type CalendarOverlayPreview = { key: string; origin?: CalendarEventSelectionOrigin } & (
  | { kind: "task"; marker: TaskDueOverlayMarker }
  | { kind: "birthday"; marker: BirthdayOverlayMarker }
  | { kind: "availability"; preview: AvailabilityPreview }
);

export type CalendarOverlayPreviewSources = {
  taskDueMarkers: readonly TaskDueOverlayMarker[];
  birthdayMarkers?: readonly BirthdayOverlayMarker[];
  availability: Pick<TeamAvailabilityState, "periodsByUser" | "members"> &
    Partial<Pick<TeamAvailabilityState, "colors">>;
};

/**
 * The overlay popover for a clicked card key. `undefined` when the key is a
 * real event; `null` when it is an overlay whose source is gone.
 */
export function resolveCalendarOverlayPreview(
  key: string,
  origin: CalendarEventSelectionOrigin | undefined,
  { taskDueMarkers, birthdayMarkers = [], availability }: CalendarOverlayPreviewSources,
): CalendarOverlayPreview | null | undefined {
  const taskId = parseTaskDueOverlayKey(key);
  if (taskId) {
    const marker =
      taskDueMarkers.find((entry) => entry.key === key) ??
      taskDueMarkers.find((entry) => entry.taskId === taskId);
    return marker ? { kind: "task", key: marker.key, marker, origin } : null;
  }
  if (isBirthdayOverlayKey(key)) {
    const marker = birthdayMarkers.find((entry) => entry.key === key);
    return marker ? { kind: "birthday", key, marker, origin } : null;
  }
  if (parseAvailabilityOverlayKey(key)) {
    const preview = resolveAvailabilityPreview(
      key,
      availability.periodsByUser,
      availability.members,
      availability.colors,
    );
    return preview ? { kind: "availability", key, preview, origin } : null;
  }
  return undefined;
}

export function CalendarOverlayPopover({
  preview,
  labels,
  locale,
  timeZone,
  onClose,
  onOpenInTasks,
  onOpenContact,
}: {
  preview: CalendarOverlayPreview;
  labels: CalendarUILabels;
  locale: string;
  timeZone?: string;
  onClose: () => void;
  onOpenInTasks?: (href: string) => void;
  onOpenContact?: (href: string) => void;
}) {
  if (preview.kind === "birthday") {
    return (
      <CalendarBirthdayPopover
        marker={preview.marker}
        labels={labels}
        locale={locale}
        origin={preview.origin}
        onClose={onClose}
        onOpenContact={onOpenContact}
      />
    );
  }
  if (preview.kind === "availability") {
    return (
      <CalendarAvailabilityPopover
        open
        preview={preview.preview}
        labels={labels}
        locale={locale}
        timeZone={timeZone}
        origin={preview.origin}
        onClose={onClose}
      />
    );
  }
  return (
    <CalendarTaskDuePopover
      open
      marker={preview.marker}
      labels={labels}
      locale={locale}
      origin={preview.origin}
      onClose={onClose}
      onOpenInTasks={onOpenInTasks}
    />
  );
}
