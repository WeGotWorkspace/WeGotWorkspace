import type { DocsHomeNewFolderState } from "@/docs-core/src/use-docs-home-new-folder";
import { useMemo } from "react";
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
import { DriveCreateMarkdownDialog } from "@/drive-core/src/drive-create-markdown-dialog";
import { DriveMoveToDialog } from "@/drive-core/src/drive-move-to-dialog";
import { driveLabels, type DriveUILabels } from "@/drive-core/src/drive-labels";
import { driveGroupUiPath } from "@/lib/files/drive-path-utils";
import type { DriveAPIOperations, DriveShareOperations } from "@/lib/files/drive-types";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import { docxImportLabels } from "@/docs-core/src/docx-import/docx-import-labels";
import type { DocsHomeActions } from "@/docs-core/src/use-docs-home-actions";
import type { DocsHomeCreateDialogState } from "@/docs-core/src/use-docs-home-create-dialog";
import {
  buildDocsFolderPickerRootLabels,
  DOCS_DRIVE_UI_PERSONAL_PATH,
  type DocsHomeGroupRoot,
} from "@/docs-core/src/docs-home-drives";

type DocsHomeModalsProps = {
  actions: DocsHomeActions;
  labels: DocsUILabels;
  files: DriveFile[];
  username: string;
  /** Labeled group roots (SST) — slugs for paths, labels for picker chrome. */
  groupRoots: readonly DocsHomeGroupRoot[];
  operations?: DriveAPIOperations;
  shareOperations?: Pick<DriveShareOperations, "getAtPath">;
  createDialog?: DocsHomeCreateDialogState;
  /** New folder: name only in the open folder, name and folder from the sidebar. */
  newFolder?: DocsHomeNewFolderState;
  /** Dialog wording for an app's own import (Sheets); Word import wording otherwise. */
  importLabels?: { title: string; description: (name: string) => string; confirm: string };
};

/** The New document dialog, worded for Import docx file(s) when Word files were picked (#1619). */
function docsHomeCreateDialogLabels(
  labels: DriveUILabels,
  importSourceName: string | null,
  importCount: number,
  importLabels?: DocsHomeModalsProps["importLabels"],
): DriveUILabels {
  if (importCount > 1) {
    return {
      ...labels,
      createMarkdownDialogTitle: docxImportLabels.importManyDialogTitle,
      createMarkdownDialogDescription: docxImportLabels.importManyDialogDescription(importCount),
      createMarkdownDialogConfirm: docxImportLabels.importDialogConfirm,
    };
  }
  if (!importSourceName) return labels;
  if (importLabels)
    return {
      ...labels,
      createMarkdownDialogTitle: importLabels.title,
      createMarkdownDialogDescription: importLabels.description(importSourceName),
      createMarkdownDialogConfirm: importLabels.confirm,
    };
  return {
    ...labels,
    createMarkdownDialogTitle: docxImportLabels.importDialogTitle,
    createMarkdownDialogDescription: docxImportLabels.importDialogDescription(importSourceName),
    createMarkdownDialogConfirm: docxImportLabels.importDialogConfirm,
  };
}

export function DocsHomeModals({
  actions,
  labels,
  files,
  username,
  groupRoots,
  operations,
  shareOperations,
  createDialog,
  newFolder,
  importLabels,
}: DocsHomeModalsProps) {
  const {
    renameState,
    renameName,
    setRenameName,
    submitRename,
    closeRename,
    moveState,
    closeMove,
    confirmMove,
    deleteState,
    closeDelete,
    confirmTrash,
  } = actions;

  const groupPaths = useMemo(
    () => groupRoots.map((root) => driveGroupUiPath(root.slug)),
    [groupRoots],
  );
  const groupRootNames = useMemo(() => new Set(groupRoots.map((root) => root.slug)), [groupRoots]);
  const folderPickerRootLabels = useMemo(
    () => buildDocsFolderPickerRootLabels(groupRoots, labels.homeMyDrive),
    [groupRoots, labels.homeMyDrive],
  );
  const moveTarget = moveState ? actions.fileById(moveState.ids[0]!) : null;

  return (
    <>
      <RenameFileDialog
        open={!!renameState}
        title={labels.renameDialogTitle}
        description={labels.renameDialogDescription}
        placeholder="Name"
        cancelLabel={labels.cancel}
        confirmLabel={labels.renameAction}
        baseName={renameName}
        extension={renameState?.extension}
        surfaceClassName="docs-dialog-surface"
        onBaseNameChange={setRenameName}
        onClose={closeRename}
        onSubmit={submitRename}
      />

      <AlertDialog open={!!deleteState} onOpenChange={(open) => !open && closeDelete()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteState?.permanent
                ? labels.homeDeletePermanentlyTitle
                : labels.homeMoveToTrashTitle}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteState?.permanent
                ? deleteState.ids.length === 1
                  ? labels.homeDeletePermanentlyOne
                  : labels.homeDeletePermanentlyMany(deleteState.ids.length)
                : deleteState && deleteState.ids.length === 1
                  ? labels.homeMoveToTrashOne
                  : labels.homeMoveToTrashMany(deleteState?.ids.length ?? 0)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={confirmTrash}
            >
              {deleteState?.permanent
                ? labels.homeDeletePermanentlyAction
                : labels.homeMoveToTrashAction}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DriveMoveToDialog
        open={!!moveState}
        labels={driveLabels}
        files={files}
        groupPaths={groupPaths}
        moveIds={moveState?.ids ?? []}
        view={{ type: "folder", path: DOCS_DRIVE_UI_PERSONAL_PATH }}
        singleItemParent={moveTarget?.parent}
        operations={operations}
        shareOperations={shareOperations}
        currentUsername={username}
        groupRootNames={groupRootNames}
        rootLabels={folderPickerRootLabels}
        dialogSurfaceClassName="docs-dialog-surface"
        onClose={closeMove}
        onConfirm={confirmMove}
      />

      {createDialog ? (
        <DriveCreateMarkdownDialog
          open={createDialog.createDialogOpen}
          labels={docsHomeCreateDialogLabels(
            // The home's own "New …" (Docs: New document, Sheets: New spreadsheet).
            { ...driveLabels, createMarkdownDialogTitle: labels.homeNewDocument },
            createDialog.createDialogImportSourceName,
            createDialog.createDialogImportCount,
            importLabels,
          )}
          hideName={createDialog.createDialogImportCount > 1}
          defaultName={createDialog.createDialogDefaultName}
          initialBrowsePath={createDialog.createDialogBrowsePath}
          fixedDestinationPath={createDialog.createDialogFixedPath}
          files={files}
          groupPaths={groupPaths}
          view={createDialog.createDialogView}
          operations={operations}
          shareOperations={shareOperations}
          currentUsername={username}
          groupRootNames={groupRootNames}
          rootLabels={folderPickerRootLabels}
          dialogSurfaceClassName="docs-dialog-surface"
          onClose={createDialog.closeCreateDialog}
          onConfirm={createDialog.confirmCreateDocument}
        />
      ) : null}

      {newFolder ? (
        <DriveCreateMarkdownDialog
          open={newFolder.open}
          kind="folder"
          labels={
            // In the open folder there is no "where" to choose.
            newFolder.fixedPath
              ? { ...driveLabels, createFolderDialogDescription: "" }
              : driveLabels
          }
          defaultName=""
          initialBrowsePath={newFolder.browsePath}
          fixedDestinationPath={newFolder.fixedPath}
          files={files}
          groupPaths={groupPaths}
          view={{ type: "folder", path: newFolder.browsePath }}
          operations={operations}
          shareOperations={shareOperations}
          currentUsername={username}
          groupRootNames={groupRootNames}
          rootLabels={folderPickerRootLabels}
          dialogSurfaceClassName="docs-dialog-surface"
          onClose={newFolder.close}
          onConfirm={newFolder.confirm}
        />
      ) : null}
    </>
  );
}
