import { ChevronDown, ImageOff } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

export type MailRemoteImagesBannerProps = {
  L: MailUILabels;
  /** Load images for this message (this session). Absent: the banner only states it. */
  onLoad?: () => void;
  /** Add the sender to the list, then load. Absent: no such choice (no sender or no list). */
  onAlways?: () => void;
  /** The list cannot change now (offline): that choice is left out and the line says why. */
  alwaysOffline?: boolean;
};

/**
 * The quiet line above a message whose remote images are held back: a mark, "Images are
 * hidden", and with the setting Ask a split button at the end of the line: Load images, with
 * Always from this sender in the menu beside it (as Send keeps Send later beside it).
 */
export function MailRemoteImagesBanner({
  L,
  onLoad,
  onAlways,
  alwaysOffline = false,
}: MailRemoteImagesBannerProps) {
  const showAlways = Boolean(onAlways) && !alwaysOffline;
  return (
    <div className="mail-html__notice" role="status">
      <ImageOff className="mail-html__notice-icon" aria-hidden />
      <span className="mail-html__notice-text">
        {L.remoteImagesBlocked}
        {onAlways && alwaysOffline ? `. ${L.alwaysFromSenderOffline}` : null}
      </span>
      {onLoad ? (
        <span className="mail-html__notice-actions" data-split={showAlways || undefined}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onLoad}
            className="mail-html__notice-load"
          >
            {L.loadRemoteImages}
          </Button>
          {showAlways ? (
            <DropdownMenu
              align="end"
              items={[{ id: "always", label: L.alwaysFromSender, onClick: () => onAlways?.() }]}
              trigger={
                <IconButton
                  label={L.remoteImagesOptions}
                  icon={<ChevronDown />}
                  variant="outline"
                  size="sm"
                  className="mail-html__notice-more"
                />
              }
            />
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
