import { MessageSquare, SquareArrowOutUpRight } from "lucide-react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

type SheetsPhoneMenuItemsInput = {
  labels: Pick<SheetsLabels, "share" | "commentsToggleHide" | "commentsToggleShow">;
  onShare?: () => void;
  /** Whether this spreadsheet has comments to toggle. */
  comments: boolean;
  commentsOpen: boolean;
  setCommentsOpen: (open: boolean) => void;
};

/**
 * Phones: Share and the comments toggle move from the header into the ⋮ menu, as in
 * Docs, followed by a separator before the menu's own items. Empty when neither applies.
 */
export function sheetsPhoneMenuItems({
  labels,
  onShare,
  comments,
  commentsOpen,
  setCommentsOpen,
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
  if (comments) {
    items.push({
      id: "comments",
      label: commentsOpen ? labels.commentsToggleHide : labels.commentsToggleShow,
      icon: <MessageSquare aria-hidden />,
      checked: commentsOpen,
      onClick: () => setCommentsOpen(!commentsOpen),
    });
  }
  if (items.length > 0) items.push({ type: "separator", id: "phone-actions-sep" });
  return items;
}
