import { FolderUp, Sheet, Upload, ScrollText } from "lucide-react";
import type { DropdownMenuItemProps } from "@/menu-dropdown/src/dropdown-menu";
import {
  SidebarSegmentedNewMenu,
  type SidebarSegmentedNewMenuVariant,
} from "@/sidebar-segmented-new-menu/src/sidebar-segmented-new-menu";
import type { DriveUILabels } from "@/drive-core/src/drive-labels";

export type DriveNewMenuProps = {
  labels: Pick<
    DriveUILabels,
    | "newFolder"
    | "newButtonMenu"
    | "uploadFiles"
    | "uploadFolder"
    | "newMarkdown"
    | "newSpreadsheet"
  >;
  /** Omitted for a share-link guest, who cannot create folders (#1712). */
  onCreateFolder?: () => void;
  /** Omitted when the session cannot upload (a guest on a view link). */
  onUploadFiles?: () => void;
  /** Omitted without the upload queue: folders upload through it only (#1620). */
  onUploadFolder?: () => void;
  onCreateMarkdown?: () => void;
  /** New spreadsheet: an empty `.ycsv` that opens in Sheets. */
  onCreateSpreadsheet?: () => void;
  /** `stroke` under an empty folder; the sidebar keeps the primary fill. */
  variant?: SidebarSegmentedNewMenuVariant;
};

export function DriveNewMenu({
  labels,
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
  onCreateMarkdown,
  onCreateSpreadsheet,
  variant,
}: DriveNewMenuProps) {
  if (!onCreateFolder) {
    // A guest on a link that allows uploads: uploading is the only action.
    return onUploadFiles ? (
      <SidebarSegmentedNewMenu
        variant={variant}
        mainLabel={labels.uploadFiles}
        menuLabel={labels.newButtonMenu}
        onMainAction={onUploadFiles}
        icon={<Upload aria-hidden />}
      />
    ) : null;
  }
  const items: DropdownMenuItemProps[] = [];
  if (onUploadFiles) {
    items.push({
      id: "upload-files",
      label: labels.uploadFiles,
      icon: <Upload aria-hidden />,
      onClick: onUploadFiles,
    });
  }
  if (onUploadFolder) {
    items.push({
      id: "upload-folder",
      label: labels.uploadFolder,
      icon: <FolderUp aria-hidden />,
      onClick: onUploadFolder,
    });
  }
  if (onCreateMarkdown) {
    items.push({
      id: "create-markdown",
      label: labels.newMarkdown,
      icon: <ScrollText aria-hidden />,
      onClick: onCreateMarkdown,
    });
  }
  if (onCreateSpreadsheet) {
    items.push({
      id: "create-spreadsheet",
      label: labels.newSpreadsheet,
      icon: <Sheet aria-hidden />,
      onClick: onCreateSpreadsheet,
    });
  }

  return (
    <SidebarSegmentedNewMenu
      variant={variant}
      mainLabel={labels.newFolder}
      menuLabel={labels.newButtonMenu}
      onMainAction={onCreateFolder}
      items={items}
    />
  );
}
