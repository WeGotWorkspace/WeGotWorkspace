import { useCallback, useState, type ReactNode } from "react";
import { RenameFileDialog } from "@/dialogs/src/rename-file-dialog";
import { SidePanel } from "@/sidebar-panel/src/side-panel";
import { useSidePanelLayout } from "@/sidebar-panel/src/use-side-panel-layout";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { extensionFromFileName } from "@/lib/files/file-name-utils";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";
import { useVersionHistory, type VersionHistoryEditor } from "./use-version-history";
import type { VersionRow } from "./version-history-list";
import { versionHistoryLabels as L, versionWhen } from "./version-history-labels";
import { VersionHistoryPanel, type VersionNameTarget } from "./version-history-panel";
import { VersionView, type VersionViewProps } from "./version-view";

export type VersionHistoryHostInput = {
  nodeId: string | null | undefined;
  /** Drive path (also the file name and type). */
  path: string | null;
  open: boolean;
  onClose: () => void;
  /** Inside Docs or Sheets; null in a list. */
  editor?: VersionHistoryEditor | null;
  dialogSurfaceClassName: string;
  /** The version view's body for this file type; unset: plain text with a line diff. */
  renderBody?: VersionViewProps["renderBody"];
  toolbarClassName?: VersionViewProps["toolbarClassName"];
  source?: FileVersionsSource;
};

function fileNameOf(path: string | null): string {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/**
 * Everything an entry point needs (Epic #2399): the panel, the version view in place
 * of the document, and the toasts of restore, name and copy. Docs and Sheets render `panel` and `view`; the behaviour lives here once.
 */
export function useVersionHistoryHost({
  nodeId,
  path,
  open,
  onClose,
  editor = null,
  dialogSurfaceClassName,
  renderBody,
  toolbarClassName,
  source,
}: VersionHistoryHostInput): { panel: ReactNode; view: ReactNode } {
  const history = useVersionHistory({ nodeId, path, open, editor, source });
  const toast = useAppToast();
  // Docked from 1160 px, a drawer below: the same breakpoint as Calendar invitations.
  const drawer = useSidePanelLayout() === "drawer";
  const fileName = fileNameOf(path);
  const extension = extensionFromFileName(fileName);
  const collabEditable = isDocsCollabEditablePath(path);
  const offline = history.data.offline;
  const [nameTarget, setNameTarget] = useState<VersionNameTarget | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [naming, setNaming] = useState(false);
  const requestName = useCallback((target: VersionNameTarget) => {
    setNameDraft(target.kind === "rename" ? (target.row.version.name ?? "") : "");
    setNameTarget(target);
  }, []);

  const copyText = useCallback(
    async (row: VersionRow) => {
      const text = await history.readText(row.version.versionId);
      if (text === null) {
        toast.show(L.availableWhenOnline);
        return;
      }
      await navigator.clipboard.writeText(text);
      toast.showSuccess(L.copied);
    },
    [history, toast],
  );

  const restore = useCallback(
    async (row: VersionRow) => {
      try {
        const outcome = await history.restore(row.version.versionId);
        history.select(null);
        if (outcome === "unchanged") toast.show(L.alreadyCurrent);
        else if (outcome === "pending") toast.show(L.savedWhenOnline);
        else if (history.undo) {
          const undo = history.undo;
          // Undo steps back the restore only; after another edit it would undo that edit too.
          const onUndo = () => {
            if (!undo()) toast.show(L.undoAfterEdit);
          };
          toast.showSuccess(L.restored, { canUndo: true, onUndo, undoLabel: L.undo });
        } else toast.showSuccess(L.restored);
      } catch (error) {
        const onlyOnline = error instanceof Error && error.name === "VersionOnlyOnlineError";
        toast.showError(onlyOnline ? L.availableWhenOnline : L.restoreFailed);
      }
    },
    [history, toast],
  );

  const nameCurrent = useCallback(
    async (name: string) => {
      try {
        if (!(await history.nameCurrent(name))) toast.showError(L.nameFailed);
      } catch {
        toast.showError(L.nameFailed);
      }
    },
    [history, toast],
  );

  const rename = useCallback(
    async (row: VersionRow, name: string | null) => {
      try {
        await history.rename(row.version.versionId, name);
      } catch {
        toast.showError(L.nameFailed);
      }
    },
    [history, toast],
  );

  const submitName = async () => {
    const name = nameDraft.trim();
    if (!nameTarget || !name) return;
    setNaming(true);
    try {
      if (nameTarget.kind === "current") await nameCurrent(name);
      else await rename(nameTarget.row, name);
      setNameTarget(null);
    } finally {
      setNaming(false);
    }
  };

  const actions = {
    nameCurrent,
    rename,
    restore,
    copyText,
  };

  const selected = open ? history.selected : null;
  // Any sealed version opens; the open head is the live document itself.
  const showView = history.inEditor && selected !== null && selected.version.sealedAt !== null;
  // As a drawer the panel would cover the version, so it steps aside; Back returns to it.
  const viewOverDrawer = drawer && showView;
  const close = () => {
    history.select(null);
    onClose();
  };

  const content = (
    <VersionHistoryPanel
      history={history}
      onClose={close}
      onRequestName={requestName}
      collabEditable={collabEditable}
      actions={actions}
    />
  );

  // Restoring replaces the document: ask first, in the suite's confirm dialog.
  const { confirmDialog, requestConfirm } = useConfirmDialog({
    contentClassName: dialogSurfaceClassName,
  });
  const confirmRestore = (row: VersionRow) =>
    requestConfirm({
      title: L.confirmRestore(row.version.name ?? versionWhen(row.time)),
      description: L.confirmRestoreHint,
      confirmLabel: L.restore,
      cancelLabel: L.cancel,
      onConfirm: () => void restore(row),
    });

  const panel = (
    <>
      <SidePanel open={open && !viewOverDrawer} onClose={close} title={L.title} drawer={drawer}>
        {content}
      </SidePanel>
      <RenameFileDialog
        open={nameTarget !== null}
        title={nameTarget?.kind === "rename" ? L.rename : L.nameVersion}
        description={L.namePrompt}
        placeholder={L.namePlaceholder}
        cancelLabel={L.cancel}
        confirmLabel={L.save}
        baseName={nameDraft}
        onBaseNameChange={setNameDraft}
        busy={naming}
        surfaceClassName={dialogSurfaceClassName}
        onClose={() => setNameTarget(null)}
        onSubmit={() => void submitName()}
      />
      {confirmDialog}
    </>
  );

  const view = showView ? (
    <VersionView
      history={history}
      row={selected}
      renderBody={renderBody}
      toolbarClassName={toolbarClassName}
      onCopy={(row) => void copyText(row)}
      onName={(row) => requestName({ kind: "rename", row })}
      onRestore={confirmRestore}
      restoreDisabledReason={
        offline && !collabEditable ? L.restoreNeedsConnection(extension) : null
      }
      onBack={drawer ? () => history.select(null) : undefined}
    />
  ) : null;

  return { panel, view };
}
