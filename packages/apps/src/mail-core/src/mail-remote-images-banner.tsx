import { ImageOff } from "lucide-react";
import { Button } from "@/button/src/button";
import { Callout } from "@/callout/src/callout";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

export type MailRemoteImagesBannerProps = {
  L: MailUILabels;
  /** Load images for this message (this session). Absent: the banner only states it. */
  onLoad?: () => void;
  /** Add the sender to the list, then load. Absent: no such button (no sender or no list). */
  onAlways?: () => void;
  /** The list cannot change now (offline): the button shows disabled with the reason. */
  alwaysOffline?: boolean;
};

/**
 * The slim notice above a message whose remote images are held back: the suite's `Callout`,
 * with Load images and Always from this sender when the setting is Ask.
 */
export function MailRemoteImagesBanner({
  L,
  onLoad,
  onAlways,
  alwaysOffline = false,
}: MailRemoteImagesBannerProps) {
  const actions =
    onLoad || onAlways ? (
      <span className="mail-html__notice-actions">
        {onLoad ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            label={L.loadRemoteImages}
            onClick={onLoad}
          />
        ) : null}
        {onAlways ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            label={L.alwaysFromSender}
            disabled={alwaysOffline}
            title={alwaysOffline ? L.alwaysFromSenderOffline : undefined}
            onClick={onAlways}
          />
        ) : null}
      </span>
    ) : undefined;
  return (
    <div className="mail-html__notice" role="status">
      <Callout
        severity="info"
        icon={<ImageOff className="callout__icon" aria-hidden />}
        title={L.remoteImagesBlocked}
        message={onAlways && alwaysOffline ? L.alwaysFromSenderOffline : undefined}
        action={actions}
      />
    </div>
  );
}
