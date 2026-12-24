import { useCallback, useMemo, useState } from "react";
import { FolderPlus } from "lucide-react";
import { driveLabels } from "@/drive-core/src/drive-labels";
import type { DropdownMenuItemProps } from "@/menu-dropdown/src/dropdown-menu";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { apiPathFromUiPath, uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import { useAppToast } from "@/hooks/use-app-toast";
import { DOCS_DRIVE_UI_PERSONAL_PATH } from "@/docs-core/src/docs-home-drives";

export type DocsHomeNewFolderState = {
  open: boolean;
  /** Where the picker starts. */
  browsePath: string;
  /** The open folder: the dialog asks only for a name. Null shows the folder picker. */
  fixedPath: string | null;
  close: () => void;
  confirm: (name: string, destinationPath: string) => void;
};

type UseDocsHomeNewFolderArgs = {
  /** The drive or folder open in the home (API prefix), or none. */
  browsePathPrefix: string | undefined;
  username: string;
  groupRootSlugs: readonly string[];
  operations: Pick<DriveAPIOperations, "createFolder"> | undefined;
  /** Opens the new folder's parent once it is made. */
  onCreated: (parentApiPrefix: string) => void;
};

/**
 * "New folder" in Docs and Sheets home. Under an empty folder the folder is
 * known, so it asks only for a name; in the sidebar's New menu it also asks
 * where, since the sidebar has no folder of its own.
 */
export function useDocsHomeNewFolder({
  browsePathPrefix,
  username,
  groupRootSlugs,
  operations,
  onCreated,
}: UseDocsHomeNewFolderArgs): {
  /** In the open folder: name only. Empty outside a drive. */
  menuItems: DropdownMenuItemProps[];
  /** The sidebar: name and folder. */
  sidebarMenuItems: DropdownMenuItemProps[];
  state: DocsHomeNewFolderState;
} {
  const { show, showError } = useAppToast();
  const [dialog, setDialog] = useState<{ browsePath: string; fixedPath: string | null } | null>(
    null,
  );
  const groupRootNames = useMemo(() => new Set(groupRootSlugs), [groupRootSlugs]);
  const drivePath =
    browsePathPrefix && username.trim()
      ? uiPathFromApiPath(`/${browsePathPrefix}`, username)
      : null;
  const available = Boolean(operations && username.trim());

  const menuItems = useMemo<DropdownMenuItemProps[]>(() => {
    if (!available || !drivePath) return [];
    return [
      {
        id: "docs-home-new-folder",
        label: driveLabels.newFolder,
        icon: <FolderPlus aria-hidden />,
        onClick: () => setDialog({ browsePath: drivePath, fixedPath: drivePath }),
      },
    ];
  }, [available, drivePath]);

  const sidebarMenuItems = useMemo<DropdownMenuItemProps[]>(() => {
    if (!available) return [];
    return [
      {
        id: "docs-home-new-folder",
        label: driveLabels.newFolder,
        icon: <FolderPlus aria-hidden />,
        onClick: () =>
          setDialog({ browsePath: drivePath ?? DOCS_DRIVE_UI_PERSONAL_PATH, fixedPath: null }),
      },
    ];
  }, [available, drivePath]);

  const close = useCallback(() => setDialog(null), []);
  const confirm = useCallback(
    (name: string, destinationPath: string) => {
      const folderName = name.trim();
      if (!folderName || !operations) return;
      setDialog(null);
      const cwd = apiPathFromUiPath(destinationPath, username, groupRootNames);
      void operations
        .createFolder({ cwd, name: folderName })
        .then(() => {
          show(`Folder “${folderName}” created`, { icon: <FolderPlus className="size-4" /> });
          onCreated(cwd.replace(/^\/+|\/+$/g, ""));
        })
        .catch((error: unknown) =>
          showError(error instanceof Error ? error.message : String(error)),
        );
    },
    [groupRootNames, onCreated, operations, show, showError, username],
  );

  return {
    menuItems,
    sidebarMenuItems,
    state: {
      open: dialog !== null,
      browsePath: dialog?.browsePath ?? DOCS_DRIVE_UI_PERSONAL_PATH,
      fixedPath: dialog?.fixedPath ?? null,
      close,
      confirm,
    },
  };
}
