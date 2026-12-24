import { SquareArrowOutUpRight } from "lucide-react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { ShareMenuItem } from "@/lib/share-menu/share-menu-items";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

type SheetsPhoneMenuItemsInput = {
  labels: Pick<SheetsLabels, "share">;
  /** The Share menu's rows (Invite others, Print): on a phone a submenu of the ⋮ menu. */
  shareItems: ShareMenuItem[];
};

/**
 * Phones: Share moves from the header into the ⋮ menu, as in Docs, followed by a separator
 * before the menu's own items.
 */
export function sheetsPhoneMenuItems({
  labels,
  shareItems,
}: SheetsPhoneMenuItemsInput): DropdownMenuEntry[] {
  return [
    {
      type: "submenu",
      id: "share",
      label: labels.share,
      icon: <SquareArrowOutUpRight aria-hidden />,
      items: shareItems,
    },
    { type: "separator", id: "phone-actions-sep" },
  ];
}
