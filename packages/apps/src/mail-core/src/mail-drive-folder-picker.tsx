import { useMemo } from "react";
import { DriveMoveToDialog } from "@/drive-core/src/drive-move-to-dialog";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { apiPathFromUiPath, driveGroupUiPath } from "@/lib/files/drive-path-utils";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { MailAccount } from "@/lib/models/mail-types";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import type { MailDriveRoot } from "@/mail-core/src/mail-save-to-drive";

export type MailDriveFolderPickerProps = {
  L: MailUILabels;
  /** The mailbox the files belong to: the picker opens on its owner's Drive. */
  account: MailAccount;
  root: MailDriveRoot;
  username: string;
  operations: DriveAPIOperations;
  onClose: () => void;
  /** The chosen folder, as a Drive API path. */
  onConfirm: (apiPath: string) => void;
};

/**
 * "Save to Drive…": Drive's folder picker (the one *Move to* uses) on the mailbox owner's Drive.
 * A Team mailbox lists only that Team's Drive, without the personal one. Its own chunk: Mail loads
 * it when the picker first opens.
 */
export function MailDriveFolderPicker({
  L,
  account,
  root,
  username,
  operations,
  onClose,
  onConfirm,
}: MailDriveFolderPickerProps) {
  const teamSlug = account.kind === "team" ? account.teamId : null;
  const startPath = teamSlug ? driveGroupUiPath(teamSlug) : "My Drive";
  const groupRootNames = useMemo(() => new Set(teamSlug ? [teamSlug] : []), [teamSlug]);
  const labels = useMemo(
    () => ({
      ...driveLabels,
      sidebarMyDrive: L.saveToDrivePersonal,
      moveDialogTitle: L.saveToDrivePickTitle,
      moveDialogDescription: L.saveToDrivePickDescription(root.name),
      moveDialogConfirm: L.saveToDrivePickConfirm,
    }),
    [L, root.name],
  );

  return (
    <DriveMoveToDialog
      open
      mode="folder-destination"
      moveIds={[]}
      labels={labels}
      files={[]}
      groupPaths={teamSlug ? [startPath] : []}
      view={{ type: "folder", path: startPath }}
      operations={operations}
      currentUsername={username}
      groupRootNames={groupRootNames}
      rootLabels={{ [startPath]: root.name }}
      hidePersonalRoot={Boolean(teamSlug)}
      onClose={onClose}
      onConfirm={(uiPath) => onConfirm(apiPathFromUiPath(uiPath, username, groupRootNames))}
    />
  );
}
