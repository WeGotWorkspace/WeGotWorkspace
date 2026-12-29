import { useMemo, useState } from "react";
import { DriveMoveToDialog } from "@/drive-core/src/drive-move-to-dialog";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { createWgwDriveOperations } from "@/lib/api/wgw/drive";
import { apiPathFromUiPath, driveGroupUiPath } from "@/lib/files/drive-path-utils";
import { mailDriveFolderLabels as labels } from "@/settings-core/src/settings-mail-drive-folder-labels";

export type SettingsMailDriveFolderPickerProps = {
  /** A Team mailbox picks only in that Team's Drive; a personal one in My Drive. */
  teamSlug: string | null;
  driveName: string;
  username: string;
  onClose: () => void;
  /** The chosen folder, as a Drive API path. */
  onConfirm: (apiPath: string) => void;
};

/**
 * Drive's folder picker (the one *Move to* and Mail's *Save to Drive…* use) on the mailbox's own
 * Drive. Its own chunk: Settings loads it when the picker first opens.
 */
export default function SettingsMailDriveFolderPicker({
  teamSlug,
  driveName,
  username,
  onClose,
  onConfirm,
}: SettingsMailDriveFolderPickerProps) {
  const [operations] = useState(() => createWgwDriveOperations("/"));
  const startPath = teamSlug ? driveGroupUiPath(teamSlug) : "My Drive";
  const groupRootNames = useMemo(() => new Set(teamSlug ? [teamSlug] : []), [teamSlug]);
  const dialogLabels = useMemo(
    () => ({
      ...driveLabels,
      sidebarMyDrive: labels.myDrive,
      moveDialogTitle: labels.pickTitle,
      moveDialogDescription: labels.pickDescription(driveName),
      moveDialogConfirm: labels.pickConfirm,
    }),
    [driveName],
  );
  return (
    <DriveMoveToDialog
      open
      mode="folder-destination"
      moveIds={[]}
      labels={dialogLabels}
      files={[]}
      groupPaths={teamSlug ? [startPath] : []}
      view={{ type: "folder", path: startPath }}
      operations={operations}
      currentUsername={username}
      groupRootNames={groupRootNames}
      rootLabels={{ [startPath]: driveName }}
      hidePersonalRoot={Boolean(teamSlug)}
      onClose={onClose}
      onConfirm={(uiPath) => onConfirm(apiPathFromUiPath(uiPath, username, groupRootNames))}
    />
  );
}
