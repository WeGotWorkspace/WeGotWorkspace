import { useMemo } from "react";
import { driveFilesFromUploadQueue } from "@/drive-core/src/drive-upload-files";
import { useDriveUploadQueue } from "@/drive-core/src/drive-upload-queue";
import { filterDriveVisibleItems } from "@/drive-core/src/drive-visible-items";
import { filterByFileTypeGroups } from "@/lib/files/file-type-groups";
import type { DriveShellState } from "@/drive-core/src/use-drive-shell";

/** Rows the main pane shows for the current view, search, and (Uploads view) queue. */
export function useDriveVisibleItems(shell: DriveShellState) {
  const {
    files,
    liveSearchResults,
    viewItems,
    starred,
    view,
    searchQuery,
    currentUsername,
    operations,
    folderPickerRootLabels,
    typeFilter,
  } = shell;
  const uploadQueue = useDriveUploadQueue(view.type === "uploads" ? operations : undefined);
  const uploadFiles = useMemo(
    () =>
      uploadQueue
        ? driveFilesFromUploadQueue(uploadQueue, currentUsername, folderPickerRootLabels)
        : null,
    [currentUsername, folderPickerRootLabels, uploadQueue],
  );
  return useMemo(() => {
    const rows = filterDriveVisibleItems({
      files,
      liveSearchResults,
      viewItems,
      starred,
      view,
      searchQuery,
      currentUsername,
      uploadFiles,
    });
    // The upload queue lists what is on its way, whatever its type.
    // None chosen is All files; the upload queue lists what is on its way, whatever its type.
    return view.type === "uploads" || typeFilter.size === 0
      ? rows
      : filterByFileTypeGroups(rows, typeFilter);
  }, [
    currentUsername,
    files,
    liveSearchResults,
    searchQuery,
    starred,
    typeFilter,
    uploadFiles,
    view,
    viewItems,
  ]);
}
