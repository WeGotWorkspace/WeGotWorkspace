import { MoreHorizontal } from "lucide-react";
import type { MailAttachment } from "@/lib/models/mail-types";
import { IconButton } from "@/button/src/button";
import { FileTileContent } from "@/drive-core/src/drive-file-tile-content";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { DialogCloseButton } from "@/ui/dialog-close-button";

export type MailAttachmentChipProps = {
  attachment: MailAttachment;
  /** In compose: takes the file off the draft. Absent shows a read-only file. */
  onRemove?: () => void;
  removeLabel?: string;
  /** In a message: downloads the file. */
  onOpen?: () => void;
  downloadLabel?: string;
  /** More for the file (Save to Drive, Save as…, Download), behind a button in the corner. */
  menu?: DropdownMenuEntry[];
  menuLabel?: string;
};

/**
 * A file on a message or a draft, drawn as the suite file tile (as Meet chat shows a shared
 * file): extension avatar, name over size. A click downloads it; the corner holds its menu
 * in a message and its remove button in compose.
 */
export function MailAttachmentChip({
  attachment,
  onRemove,
  removeLabel,
  onOpen,
  downloadLabel,
  menu,
  menuLabel,
}: MailAttachmentChipProps) {
  const content = (
    <FileTileContent id={attachment.id} name={attachment.name} sizeBytes={attachment.sizeBytes} />
  );
  const corner =
    menu && menu.length > 0 ? (
      <DropdownMenu
        align="end"
        items={menu}
        trigger={
          <IconButton
            className="mail-attachment__corner"
            label={menuLabel ?? `More for ${attachment.name}`}
            icon={<MoreHorizontal />}
            variant="ghost"
            size="md"
          />
        }
      />
    ) : onRemove ? (
      <DialogCloseButton
        className="mail-attachment__corner"
        label={removeLabel ?? `Remove ${attachment.name}`}
        size="md"
        variant="ghost"
        onClick={onRemove}
      />
    ) : null;
  return (
    <span className="file-tile-host mail-attachment" data-corner={corner ? "true" : undefined}>
      {onOpen ? (
        <button type="button" className="drive-file-tile mail-attachment__tile" onClick={onOpen}>
          {/* Named "Download" plus what the tile shows, so the visible text is in the name. */}
          <span className="sr-only">{downloadLabel ?? "Download"} </span>
          {content}
        </button>
      ) : (
        <span className="drive-file-tile mail-attachment__tile">{content}</span>
      )}
      {corner}
    </span>
  );
}
