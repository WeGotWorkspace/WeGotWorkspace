import { buttonVariants } from "@/button/src/button";
import { RenameFileDialog } from "@/dialogs/src/rename-file-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { resolveDriveFileApiPath } from "@/drive-core/src/drive-batch-utils";
import { DriveMoveToDialog } from "@/drive-core/src/drive-move-to-dialog";
import { isForeignDriveApiPath } from "@/lib/files/drive-path-utils";
import { DriveCreateMarkdownDialog } from "@/drive-core/src/drive-create-markdown-dialog";
import { DriveUploadBatchDialog } from "@/drive-core/src/drive-upload-batch-dialog";
import { TagEditDialog } from "@/tag/src/tag-edit-dialog";
import { driveBulkTagDialogLabels } from "@/drive-core/src/drive-tag-labels";
import { ShareDialog } from "@/share-ui/share-dialog";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import type { useDriveShareDialog } from "@/drive-core/src/use-drive-share-dialog";
import type { useDriveController } from "@/drive-core/src/use-drive-controller";

type DriveController = ReturnType<typeof useDriveController>;
type DriveShareDialog = ReturnType<typeof useDriveShareDialog>;

type DriveWorkspaceModalsProps = {
  controller: DriveController;
  shareOperations?: DriveShareOperations;
  shareDialog: DriveShareDialog;
};

export function DriveWorkspaceModals({
  controller,
  shareOperations,
  shareDialog,
}: DriveWorkspaceModalsProps) {
  const {
    labels,
    newFolderDialogOpen,
    setNewFolderDialogOpen,
    submitCreateFolder,
    renameDialog,
    setRenameDialog,
    renameName,
    setRenameName,
    submitRenameItem,
    fileById,
    confirmDelete,
    setConfirmDelete,
    reallyDelete,
    moveToTrash,
    moveDialog,
    setMoveDialog,
    markdownDialogOpen,
    markdownDialogDefaults,
    newFileKind,
    markdownDialogSubmitting,
    markdownDialogError,
    closeMarkdownDialog,
    submitCreateMarkdown,
    files,
    sidebarGroupPaths,
    folderPickerRootLabels,
    commitMoveToFolder,
    view,
    operations,
    currentUsername,
    groupRootNames,
  } = controller;

  const renameTarget = renameDialog ? fileById(renameDialog.id) : null;
  const closeRename = () => {
    setRenameDialog(null);
    setRenameName("");
  };
  const trashIncludesForeign =
    confirmDelete != null &&
    !confirmDelete.permanent &&
    confirmDelete.ids.some((id) => {
      const file = fileById(id);
      if (!file) return false;
      return isForeignDriveApiPath(
        resolveDriveFileApiPath(file, currentUsername, groupRootNames),
        currentUsername,
        groupRootNames,
      );
    });

  const { bulkDialog } = controller.tags;
  return (
    <>
      <TagEditDialog
        open={bulkDialog.open}
        labels={driveBulkTagDialogLabels(bulkDialog.count, bulkDialog.skipped)}
        tags={bulkDialog.tags}
        suggestions={bulkDialog.suggestions}
        onAdd={bulkDialog.onAdd}
        onRemove={bulkDialog.onRemove}
        onClose={bulkDialog.onClose}
      />
      <DriveCreateMarkdownDialog
        open={newFolderDialogOpen}
        kind="folder"
        labels={labels}
        defaultName=""
        initialBrowsePath={markdownDialogDefaults.initialBrowsePath}
        files={files}
        groupPaths={sidebarGroupPaths}
        view={view}
        operations={operations}
        shareOperations={shareOperations}
        currentUsername={currentUsername}
        groupRootNames={groupRootNames}
        rootLabels={folderPickerRootLabels}
        onClose={() => setNewFolderDialogOpen(false)}
        onConfirm={submitCreateFolder}
      />

      <RenameFileDialog
        open={!!renameDialog}
        title={labels.renameDialogTitle}
        description={
          renameTarget?.kind === "folder"
            ? labels.renameDialogDescriptionFolder
            : labels.renameDialogDescription
        }
        placeholder="Name"
        cancelLabel={labels.cancel}
        confirmLabel={labels.renameAction}
        baseName={renameName}
        extension={renameDialog?.extension}
        surfaceClassName="drive-dialog-surface"
        onBaseNameChange={setRenameName}
        onClose={closeRename}
        onSubmit={submitRenameItem}
      />

      <AlertDialog open={!!confirmDelete} onOpenChange={(open) => !open && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmDelete?.permanent ? "Delete permanently?" : "Move to Trash?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmDelete?.permanent
                ? `This will permanently delete ${confirmDelete?.ids.length} file${
                    confirmDelete && confirmDelete.ids.length === 1 ? "" : "s"
                  }. This cannot be undone.`
                : `This will move ${confirmDelete?.ids.length} file${
                    confirmDelete && confirmDelete.ids.length === 1 ? "" : "s"
                  } to Trash.${
                    trashIncludesForeign
                      ? " Items shared with you go to the owner's Trash; only the owner can restore them."
                      : ""
                  }`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                if (confirmDelete) {
                  if (confirmDelete.permanent) reallyDelete(confirmDelete.ids);
                  else moveToTrash(confirmDelete.ids);
                }
                setConfirmDelete(null);
              }}
            >
              {confirmDelete?.permanent ? "Delete" : "Move to Trash"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DriveMoveToDialog
        open={!!moveDialog}
        labels={controller.labels}
        files={moveDialog?.rows ?? files}
        groupPaths={sidebarGroupPaths}
        moveIds={moveDialog?.ids ?? []}
        view={view}
        singleItemParent={moveDialog?.ids.length === 1 ? moveDialog.rows[0]?.parent : undefined}
        operations={operations}
        shareOperations={shareOperations}
        currentUsername={currentUsername}
        groupRootNames={groupRootNames}
        rootLabels={folderPickerRootLabels}
        onClose={() => setMoveDialog(null)}
        onConfirm={(destinationPath) => {
          if (moveDialog) commitMoveToFolder(moveDialog.ids, destinationPath);
          setMoveDialog(null);
        }}
      />

      <DriveCreateMarkdownDialog
        open={markdownDialogOpen}
        labels={
          newFileKind === "spreadsheet"
            ? { ...labels, createMarkdownDialogTitle: labels.createSpreadsheetDialogTitle }
            : labels
        }
        defaultName={markdownDialogDefaults.defaultName}
        initialBrowsePath={markdownDialogDefaults.initialBrowsePath}
        files={files}
        groupPaths={sidebarGroupPaths}
        view={view}
        operations={operations}
        shareOperations={shareOperations}
        currentUsername={currentUsername}
        groupRootNames={groupRootNames}
        rootLabels={folderPickerRootLabels}
        isSubmitting={markdownDialogSubmitting}
        errorMessage={markdownDialogError}
        onClose={closeMarkdownDialog}
        onConfirm={submitCreateMarkdown}
      />

      <DriveUploadBatchDialog {...controller.uploadBatchDialog} />

      {shareOperations ? (
        <ShareDialog
          path={shareDialog.shareDialog.path}
          title={shareDialog.shareDialog.title}
          isFolder={shareDialog.shareDialog.isFolder}
          open={shareDialog.shareDialog.open}
          onOpenChange={shareDialog.handleShareDialogOpenChange}
          shareOperations={shareOperations}
        />
      ) : null}
    </>
  );
}
