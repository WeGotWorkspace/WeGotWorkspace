import { SquareArrowOutUpRight } from "lucide-react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

type SheetsPhoneMenuItemsInput = {
  labels: Pick<SheetsLabels, "share">;
  onShare?: () => void;
};

/**
 * Phones: Share moves from the header into the ⋮ menu, as in Docs, followed by a separator
 * before the menu's own items. Empty when it does not apply.
 */
export function sheetsPhoneMenuItems({
  labels,
  onShare,
}: SheetsPhoneMenuItemsInput): DropdownMenuEntry[] {
  const items: DropdownMenuEntry[] = [];
  if (onShare) {
    items.push({
      id: "share",
      label: labels.share,
      icon: <SquareArrowOutUpRight aria-hidden />,
      onClick: onShare,
    });
  }
  if (items.length > 0) items.push({ type: "separator", id: "phone-actions-sep" });
  return items;
}
