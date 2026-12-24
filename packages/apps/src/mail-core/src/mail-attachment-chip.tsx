import { ChevronDown, FileText, X } from "lucide-react";
import type { MailAttachment } from "@/lib/models/mail-types";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { formatBytes } from "@/mail-core/src/mail-thread-utils";

export type MailAttachmentChipProps = {
  attachment: MailAttachment;
  /** In compose: takes the file off the draft. Absent shows a read-only file. */
  onRemove?: () => void;
  removeLabel?: string;
  /** In a message: downloads the file. */
  onOpen?: () => void;
  downloadLabel?: string;
  /**
   * More for the file, in a menu beside the name (Save to Drive): a split button like Send's,
   * with the download as its main part.
   */
  menu?: DropdownMenuEntry[];
  menuLabel?: string;
};

/** A file on a message or a draft: icon, name and size. */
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
    <>
      <FileText className="mail-attachment__icon" aria-hidden />
      <span className="mail-attachment__name">{attachment.name}</span>
      <span className="mail-attachment__size">{formatBytes(attachment.sizeBytes)}</span>
    </>
  );
  return (
    <span className="mail-attachment">
      {onOpen ? (
        <button type="button" className="mail-attachment__main" onClick={onOpen}>
          {/* The action is part of the name; the visible text stays inside it. */}
          <span className="sr-only">{downloadLabel ?? "Download"} </span>
          {content}
        </button>
      ) : (
        <span className="mail-attachment__main">{content}</span>
      )}
      {menu && menu.length > 0 ? (
        <DropdownMenu
          align="end"
          items={menu}
          trigger={
            <button
              type="button"
              className="mail-attachment__menu"
              aria-label={menuLabel ?? `More for ${attachment.name}`}
            >
              <ChevronDown className="size-3.5" aria-hidden />
            </button>
          }
        />
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="mail-attachment__remove"
          onClick={onRemove}
          aria-label={removeLabel ?? `Remove ${attachment.name}`}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </span>
  );
}
