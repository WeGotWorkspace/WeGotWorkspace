import { ChevronDown, Download } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

export type MailAttachmentsAllButtonProps = {
  L: Pick<MailUILabels, "downloadAll" | "attachmentsMore">;
  onDownloadAll: () => void;
  /** Save all to Drive; absent shows Download all alone. */
  menu?: DropdownMenuEntry[];
};

/** Every file of a message at once: Download all, with its menu attached as Send has. */
export function MailAttachmentsAllButton({
  L,
  onDownloadAll,
  menu,
}: MailAttachmentsAllButtonProps) {
  const download = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      label={L.downloadAll}
      icon={<Download />}
      onClick={onDownloadAll}
      className={menu ? "mail-attachments-all__main" : undefined}
    />
  );
  if (!menu || menu.length === 0) return download;
  return (
    <span className="mail-attachments-all">
      {download}
      <DropdownMenu
        align="end"
        items={menu}
        trigger={
          <IconButton
            label={L.attachmentsMore}
            icon={<ChevronDown />}
            variant="outline"
            size="sm"
            className="mail-attachments-all__menu"
          />
        }
      />
    </span>
  );
}
