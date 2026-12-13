import { Button } from "@/button/src/button";
import { LoadingSpinner } from "@/loading-spinner/src/loading-spinner";
import { calendarAvailabilityLinkLabels as labels } from "@/calendar-core/src/calendar-availability-link-labels";
import {
  PublicFeedSection,
  PublicFeedSectionStatus,
} from "@/calendar-core/src/calendar-public-feed-section";
import type { AvailabilityPublicLinkController } from "@/calendar-core/src/use-availability-public-link";

/**
 * "Public feed" in the "Edit availability" dialog (#2406): the same {@link PublicFeedSection} as
 * Edit calendar, plus regenerate. "Busy only" is on by default; off follows the per-calendar detail
 * choices.
 */
export function CalendarAvailabilityLinkSection({
  controller,
}: {
  controller: AvailabilityPublicLinkController;
}) {
  const { phase, link, busy, setEnabled, setFollowDetails, regenerate, copy, retry } = controller;

  if (phase === "loading") {
    return (
      <PublicFeedSectionStatus description={labels.publicLinkHint}>
        <span
          className="calendar-availability-link__pending"
          role="status"
          aria-label={labels.loading}
        >
          <LoadingSpinner size="sm" />
        </span>
      </PublicFeedSectionStatus>
    );
  }
  if (phase !== "ready" || !link) {
    return (
      <PublicFeedSectionStatus
        description={phase === "offline" ? labels.publicLinkOffline : labels.publicLinkLoadError}
      >
        <span role={phase === "error" ? "alert" : "status"}>
          <Button type="button" variant="outline" size="sm" label={labels.retry} onClick={retry} />
        </span>
      </PublicFeedSectionStatus>
    );
  }

  return (
    <PublicFeedSection
      labels={{
        enabledHint: labels.publicLinkHint,
        disabledHint: labels.publicLinkOffHint,
        turnOn: labels.publicLinkTurnOn,
        turnOff: labels.publicLinkTurnOff,
        busyOnlyHint: labels.busyOnlyHint,
        busyOnlyTurnOn: labels.busyOnlyTurnOn,
        busyOnlyTurnOff: labels.busyOnlyTurnOff,
      }}
      url={link.enabled ? (link.httpsUrl ?? null) : null}
      busyOnly={!link.followDetails}
      pending={busy}
      onEnabledChange={(next) => void setEnabled(next)}
      onBusyOnlyChange={(next) => void setFollowDetails(!next)}
      onCopy={() => void copy()}
      onRegenerate={() => void regenerate()}
    />
  );
}
