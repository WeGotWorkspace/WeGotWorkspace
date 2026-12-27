import { ImageOff } from "lucide-react";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@/segmented-control/src/segmented-control";

export type MailRemoteImagesBannerProps = {
  L: MailUILabels;
  /** Load images for this message (this session). Absent: the banner only states it. */
  onLoad?: () => void;
  /** Add the sender to the list, then load. Absent: no such button (no sender or no list). */
  onAlways?: () => void;
  /** The list cannot change now (offline): that choice is left out and the line says why. */
  alwaysOffline?: boolean;
};

type Choice = "load" | "always";

/**
 * The quiet line above a message whose remote images are held back: a mark, why, and with the
 * setting Ask the two ways to load them as one segmented control.
 */
export function MailRemoteImagesBanner({
  L,
  onLoad,
  onAlways,
  alwaysOffline = false,
}: MailRemoteImagesBannerProps) {
  const options: SegmentedControlOption<Choice>[] = [
    ...(onLoad ? [{ value: "load" as const, label: L.loadRemoteImages }] : []),
    ...(onAlways && !alwaysOffline
      ? [{ value: "always" as const, label: L.alwaysFromSender }]
      : []),
  ];
  return (
    <div className="mail-html__notice" role="status">
      <ImageOff className="mail-html__notice-icon" aria-hidden />
      <span className="mail-html__notice-text">
        {L.remoteImagesBlocked}
        {onAlways && alwaysOffline ? ` ${L.alwaysFromSenderOffline}` : null}
      </span>
      {options.length > 0 ? (
        <SegmentedControl<Choice>
          className="mail-html__notice-actions"
          size="sm"
          value={null}
          aria-label={L.remoteImagesBlocked}
          options={options}
          onChange={(choice) => (choice === "load" ? onLoad?.() : onAlways?.())}
        />
      ) : null}
    </div>
  );
}
