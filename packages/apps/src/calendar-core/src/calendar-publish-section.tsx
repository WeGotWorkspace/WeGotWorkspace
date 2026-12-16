import type { CalendarFeedInfo, CalendarFeedMode } from "@/lib/models/calendar-types";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { PublicFeedSection } from "@/calendar-core/src/calendar-public-feed-section";

export type CalendarPublishSectionProps = {
  labels: CalendarUILabels;
  feed: CalendarFeedInfo | null;
  busy?: boolean;
  disabled?: boolean;
  onToggle: (enabled: boolean, mode?: CalendarFeedMode) => void;
  onCopyHttps: () => void;
};

/** "Public feed" in Edit calendar: the shared {@link PublicFeedSection} for one calendar's feed. */
export function CalendarPublishSection({
  labels,
  feed,
  busy = false,
  disabled = false,
  onToggle,
  onCopyHttps,
}: CalendarPublishSectionProps) {
  return (
    <PublicFeedSection
      labels={{
        enabledHint: labels.publishCalendarEnabledHint,
        disabledHint: labels.publishCalendarDisabledHint,
        turnOn: labels.publishCalendarTurnOn,
        turnOff: labels.publishCalendarTurnOff,
        busyOnlyHint: labels.publishCalendarBusyHint,
        busyOnlyTurnOn: labels.publishCalendarBusyTurnOn,
        busyOnlyTurnOff: labels.publishCalendarBusyTurnOff,
      }}
      url={feed ? feed.httpsUrl : null}
      busyOnly={feed?.mode === "busy"}
      pending={busy}
      disabled={disabled}
      onEnabledChange={(next) => onToggle(next)}
      onBusyOnlyChange={(next) => onToggle(true, next ? "busy" : "full")}
      onCopy={onCopyHttps}
    />
  );
}
