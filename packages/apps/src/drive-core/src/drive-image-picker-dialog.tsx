import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/button/src/button";
import { DriveMoveToDialog } from "@/drive-core/src/drive-move-to-dialog";
import { driveLabels } from "@/drive-core/src/drive-labels";
import {
  buildDriveFolderPickerRootLabels,
  DRIVE_UI_PERSONAL_PATH,
  fetchDriveGroupRoots,
  type DriveGroupRoot,
} from "@/drive-core/src/drive-group-roots";
import { driveGroupUiPath } from "@/lib/files/drive-path-utils";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { DriveFile } from "@/lib/files/drive-models";

export type DriveImagePickerLabels = {
  title: string;
  description: string;
  /** The footer button that opens the computer's file chooser. */
  upload: string;
  /** Sidebar name of the viewer's own drive. */
  personalDrive: string;
};

export type DriveImagePickerDialogProps = {
  open: boolean;
  operations?: DriveAPIOperations;
  currentUsername: string;
  labels: DriveImagePickerLabels;
  /** The Team drives to offer. Left out, the dialog loads them itself while open. */
  groupRoots?: readonly DriveGroupRoot[];
  /** Upload picks several files at once (Chat); Docs inserts one picture per pick. */
  multiple?: boolean;
  dialogSurfaceClassName?: string;
  listingTheme?: "docs";
  onClose: () => void;
  onSelectFile: (file: DriveFile) => void;
  onUploadFiles: (files: File[]) => void;
};

/** The Team drives, loaded each time the dialog opens. */
function useDriveGroupRootsWhileOpen(
  operations: DriveAPIOperations | undefined,
  open: boolean,
  skip: boolean,
): readonly DriveGroupRoot[] {
  const [roots, setRoots] = useState<readonly DriveGroupRoot[]>([]);
  useEffect(() => {
    if (skip || !open || !operations) return;
    const controller = new AbortController();
    void fetchDriveGroupRoots(operations, { signal: controller.signal }).then((next) => {
      if (!controller.signal.aborted) setRoots(next);
    });
    return () => controller.abort();
  }, [operations, open, skip]);
  return roots;
}

/**
 * "Insert image": pick a picture already in Drive, or upload one from the computer.
 * Drive's move dialog in file-select mode; Docs and Chat each bring their own words.
 */
export function DriveImagePickerDialog({
  open,
  operations,
  currentUsername,
  labels,
  groupRoots: givenRoots,
  multiple = false,
  dialogSurfaceClassName,
  listingTheme,
  onClose,
  onSelectFile,
  onUploadFiles,
}: DriveImagePickerDialogProps) {
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const loadedRoots = useDriveGroupRootsWhileOpen(operations, open, givenRoots !== undefined);
  const groupRoots = givenRoots ?? loadedRoots;
  const groupPaths = useMemo(
    () => groupRoots.map((root) => driveGroupUiPath(root.slug)),
    [groupRoots],
  );
  const groupRootNames = useMemo(() => new Set(groupRoots.map((root) => root.slug)), [groupRoots]);
  const rootLabels = useMemo(
    () => buildDriveFolderPickerRootLabels(groupRoots, labels.personalDrive),
    [groupRoots, labels.personalDrive],
  );
  const pickerLabels = useMemo(
    () => ({
      ...driveLabels,
      sidebarMyDrive: labels.personalDrive,
      fileSelectDialogTitle: labels.title,
      fileSelectDialogDescription: labels.description,
    }),
    [labels.description, labels.personalDrive, labels.title],
  );

  return (
    <>
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        multiple={multiple}
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(event) => {
          const chosen = event.target.files;
          if (chosen && chosen.length > 0) {
            onUploadFiles(Array.from(chosen));
          }
          event.target.value = "";
        }}
      />

      <DriveMoveToDialog
        mode="file-select"
        open={open}
        labels={pickerLabels}
        files={[]}
        groupPaths={groupPaths}
        view={{ type: "folder", path: DRIVE_UI_PERSONAL_PATH }}
        operations={operations}
        currentUsername={currentUsername}
        groupRootNames={groupRootNames}
        rootLabels={rootLabels}
        dialogSurfaceClassName={dialogSurfaceClassName}
        listingTheme={listingTheme}
        footerStart={
          <Button variant="outline" onClick={() => uploadInputRef.current?.click()}>
            {labels.upload}
          </Button>
        }
        onClose={onClose}
        onSelectFile={onSelectFile}
      />
    </>
  );
}
