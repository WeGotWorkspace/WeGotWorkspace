import { useCallback, useState, type ReactNode } from "react";
import { RenameFileDialog } from "@/dialogs/src/rename-file-dialog";
import { useAppToast } from "@/hooks/use-app-toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { extensionFromFileName } from "@/lib/files/file-name-utils";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";
import { useVersionHistory, type VersionHistoryEditor } from "./use-version-history";
import type { VersionRow } from "./version-history-list";
import { versionHistoryLabels as L } from "./version-history-labels";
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
  /** From a list: "Open" opens the file in its editor. */
  onOpenFile?: () => void;
  /** Opened from a list: the file name shows under the title. */
  showFileName?: boolean;
  source?: FileVersionsSource;
};

function fileNameOf(path: string | null): string {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/**
 * Everything an entry point needs (Epic #2399): the panel, the version view in place
 * of the document, and the toasts of restore, name and copy. Docs, Sheets, Docs home
 * and Drive render `panel` and `view`; the behaviour lives here once.
 */
export function useVersionHistoryHost({
  nodeId,
  path,
  open,
  onClose,
  editor = null,
  dialogSurfaceClassName,
  renderBody,
  onOpenFile,
  showFileName = false,
  source,
}: VersionHistoryHostInput): { panel: ReactNode; view: ReactNode } {
  const history = useVersionHistory({ nodeId, path, open, editor, source });
  const toast = useAppToast();
  const phone = useIsMobile();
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
          toast.showSuccess(L.restored, { canUndo: true, onUndo: undo, undoLabel: L.undo });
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
    open: onOpenFile ? () => onOpenFile() : undefined,
  };

  if (!open) return { panel: null, view: null };

  const selected = history.selected;
  // Any sealed version opens; the open head is the live document itself.
  const showView = history.inEditor && selected !== null && selected.version.sealedAt !== null;
  // Phone: the panel is full screen, and a version is its own screen with a back arrow.
  const phoneView = phone && showView;

  // The shared right-hand dock: each app's `--workspace-panel-width` sizes it.
  const panel = (
    <div
      className="workspace-app-layout__panel version-history-dock"
      data-open={phoneView ? "false" : "true"}
      inert={phoneView || undefined}
    >
      <VersionHistoryPanel
        history={history}
        onClose={() => {
          history.select(null);
          onClose();
        }}
        fileName={showFileName ? fileName : undefined}
        onRequestName={requestName}
        collabEditable={collabEditable}
        actions={actions}
      />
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
    </div>
  );

  const view = showView ? (
    <VersionView
      history={history}
      row={selected}
      renderBody={renderBody}
      onCopy={(row) => void copyText(row)}
      onName={(row) => requestName({ kind: "rename", row })}
      onRestore={(row) => void restore(row)}
      restoreDisabledReason={
        offline && !collabEditable ? L.restoreNeedsConnection(extension) : null
      }
      onBack={phone ? () => history.select(null) : undefined}
    />
  ) : null;

  return { panel, view };
}
