import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/button/src/button";
import type { DrivePickerFileKinds } from "@/drive-core/src/drive-folder-picker-utils";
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
  /** The footer button that opens the computer's file chooser (needed with `onUploadFiles`). */
  upload?: string;
  /** The confirm button; default "Insert". */
  select?: string;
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
  /** Files listed: images (default) or every kind (Chat's Attach file). */
  fileKinds?: DrivePickerFileKinds;
  /** Where the dialog opens, as a Drive UI path (a Team drive, say); default the personal Drive. */
  startPath?: string;
  dialogSurfaceClassName?: string;
  listingTheme?: "docs";
  onClose: () => void;
  onSelectFile: (file: DriveFile) => void;
  /** Left out: no upload button (picking only). */
  onUploadFiles?: (files: File[]) => void;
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
 * ""Insert image": pick a picture already in Drive, or upload one from the computer. With `fileKinds="any"` and no upload it is a plain Drive file picker.
 * Drive's move dialog in file-select mode; Docs and Chat each bring their own words.
 */
export function DriveImagePickerDialog({
  open,
  operations,
  currentUsername,
  labels,
  groupRoots: givenRoots,
  multiple = false,
  fileKinds = "images",
  startPath = DRIVE_UI_PERSONAL_PATH,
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
      ...(labels.select ? { fileSelectDialogInsert: labels.select } : {}),
    }),
    [labels.description, labels.personalDrive, labels.select, labels.title],
  );

  return (
    <>
      {onUploadFiles ? (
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
      ) : null}

      <DriveMoveToDialog
        mode="file-select"
        fileKinds={fileKinds}
        open={open}
        labels={pickerLabels}
        files={[]}
        groupPaths={groupPaths}
        view={{ type: "folder", path: startPath }}
        operations={operations}
        currentUsername={currentUsername}
        groupRootNames={groupRootNames}
        rootLabels={rootLabels}
        dialogSurfaceClassName={dialogSurfaceClassName}
        listingTheme={listingTheme}
        footerStart={
          onUploadFiles ? (
            <Button variant="outline" onClick={() => uploadInputRef.current?.click()}>
              {labels.upload}
            </Button>
          ) : undefined
        }
        onClose={onClose}
        onSelectFile={onSelectFile}
      />
    </>
  );
}
