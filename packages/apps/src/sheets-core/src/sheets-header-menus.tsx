import { FileDown, FileSpreadsheet, Keyboard } from "lucide-react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { inviteMenuItem, printMenuItem, shareMenuItems } from "@/lib/share-menu/share-menu-items";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { sheetsPhoneMenuItems } from "@/sheets-core/src/sheets-phone-menu-items";

/**
 * The header's two menus. Share, as in Docs: Invite others, then Print (the browser's dialog
 * saves as PDF too). Less used actions sit behind ⋮; on a phone Share joins them as a submenu.
 */
export function sheetsHeaderMenus({
  labels,
  isMobile,
  sheetPage,
  onShare,
  onPrint,
  onDownloadXlsx,
  onDownloadCsv,
  onShortcuts,
}: {
  labels: SheetsLabels;
  isMobile: boolean;
  /** Print and the CSV download need an open sheet (not the settings pages). */
  sheetPage: boolean;
  onShare?: () => void;
  onPrint: () => void;
  onDownloadXlsx: () => void;
  onDownloadCsv: () => void;
  onShortcuts: () => void;
}): { shareItems: ReturnType<typeof shareMenuItems>; moreItems: DropdownMenuEntry[] } {
  const shareItems = shareMenuItems({
    invite: onShare ? inviteMenuItem({ label: labels.inviteOthers, onClick: onShare }) : undefined,
    print: printMenuItem({ label: labels.print, disabled: !sheetPage, onClick: onPrint }),
  });
  const moreItems: DropdownMenuEntry[] = [
    ...(isMobile ? sheetsPhoneMenuItems({ labels, shareItems }) : []),
    {
      id: "download-xlsx",
      label: labels.downloadXlsx,
      icon: <FileSpreadsheet aria-hidden />,
      onClick: onDownloadXlsx,
    },
    {
      id: "download-csv",
      label: labels.downloadCsv,
      icon: <FileDown aria-hidden />,
      disabled: !sheetPage,
      onClick: onDownloadCsv,
    },
    { type: "separator", id: "download-sep" },
    {
      id: "shortcuts",
      label: labels.shortcutsToggle,
      icon: <Keyboard aria-hidden />,
      onClick: onShortcuts,
    },
  ];
  return { shareItems, moreItems };
}
