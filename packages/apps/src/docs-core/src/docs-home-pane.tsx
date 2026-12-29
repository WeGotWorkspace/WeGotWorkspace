import type { RowTagEditor } from "@/drive-core/src/drive-row-tags";
import { useCallback, useMemo, useRef, useState } from "react";
import { DriveListLoadMore } from "@/drive-core/src/drive-list-load-more";
import type { Dispatch, MouseEvent as ReactMouseEvent, ReactNode, SetStateAction } from "react";
import { CloudOff, FileText } from "lucide-react";
import { CollectionState } from "@/collection-state/src/collection-state";
import { ViewHeader } from "@/view-header/src/view-header";
import { ViewModeToggle, type ViewMode } from "@/view-mode-toggle/src/view-mode-toggle";
import { useIsTouch } from "@/hooks/use-is-touch";
import { useWorkspaceListController } from "@/hooks/use-workspace-list-controller";
import { useWorkspaceListKeyboardShortcuts } from "@/hooks/use-workspace-list-keyboard-shortcuts";
import { DriveGridView } from "@/drive-core/src/drive-browser";
import { DriveListView } from "@/drive-core/src/drive-list-view";
import type { FolderDropZoneProps } from "@/drive-core/src/drive-browser-item-parts";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DriveFileMenuAction } from "@/drive-core/src/drive-file-actions";
import { driveLabels } from "@/drive-core/src/drive-labels";
import type { DriveViewState } from "@/drive-core/src/use-drive-tree-rows";
import { useDriveSelectionBar } from "@/drive-core/src/use-drive-selection-bar";
import type { DriveAPIOperations, DriveShareOperations } from "@/lib/files/drive-types";
import { useDriveGridPreviews } from "@/drive-core/src/use-drive-grid-previews";
import { useListSort } from "@/hooks/use-list-sort";
import {
  DRIVE_LIST_SORT_COLUMNS,
  sortDriveFiles,
  type DriveListSort,
} from "@/drive-core/src/drive-list-sort";
import { useDriveShareDialog } from "@/drive-core/src/use-drive-share-dialog";
import { useDriveShareMyRights } from "@/drive-core/src/use-drive-share-my-rights";
import { resolveDriveFileCanManageStructure } from "@/drive-core/src/drive-file-structure-rights";
import { resolveGridFilePreview } from "@/lib/file-preview/file-preview-utils";
import type { FilePreviewPayload } from "@/lib/file-preview/file-preview-types";
import { ShareDialog } from "@/share-ui/share-dialog";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";

/** The home list is server-driven; the controller never mutates items locally. */
const noop = () => {};
const noopUndo = () => false;
const noopSetItems: Dispatch<SetStateAction<DriveFile[]>> = () => {};
/** Docs home has no folders to drop on: one shared value, so list rows stay memoised. */
const noFolderDropZone = (): FolderDropZoneProps => ({});

/** Docs home opens newest first, like the server order. */
const DOCS_HOME_DEFAULT_SORT: DriveListSort = { key: "modified", direction: "desc" };
const DOCS_HOME_SORT_STORAGE_KEY = "wgw.docs.listSort";

export type DocsHomePaneProps = {
  labels: DocsUILabels;
  /** Header title; defaults to `labels.homeTitle`. */
  title?: string;
  /** Before the title: the folder trail of a folder inside a drive. */
  titlePrefix?: ReactNode;
  /** Before the view switch: the file type filter. */
  headerFilter?: ReactNode;
  /** After the title (the Team's avatar stack in a Team drive). */
  headerPeople?: ReactNode;
  /** Rows shown greyed and not opened (other files with All files on). */
  isItemDisabled?: (file: DriveFile) => boolean;
  /** Empty-state copy; defaults to `labels.homeEmpty`. */
  emptyMessage?: string;
  /** Empty-state icon; defaults to a document icon. Use Share for Shared with me. */
  emptyIcon?: ReactNode;
  /** Under the empty-state copy, such as the New document button. */
  emptyAction?: ReactNode;
  files: DriveFile[];
  /** Shows the loading state while `files` is still empty. */
  loading: boolean;
  /**
   * The local tree's state for this view (#2063 C4): `pending` until its first
   * read answers (nothing shows, neither loading nor empty), `not-available`
   * offline before the view ever synced (never the empty state).
   */
  viewState?: DriveViewState;
  /** Rows are visible while the list refreshes in the background. */
  refreshing?: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  /** Between the header and the list, e.g. the `NoticeBar` for stuck sync (#1895). */
  notice?: ReactNode;
  /** Row ids with pending offline sync (collab save, outbox, or body hydration). */
  offlinePendingSyncIds?: ReadonlySet<string>;
  offlineLabels?: {
    offlineAvailable: string;
    offlinePendingSync: string;
  };
  query: string;
  onQueryChange: (query: string) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onLoadMore: () => void;
  onOpenFile: (file: DriveFile) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Star map keyed by file id. Defaults to empty when actions are not wired. */
  starred?: Record<string, boolean>;
  onStar?: (id: string) => void;
  onDownload?: (file: DriveFile) => void;
  onRename?: (file: DriveFile) => void;
  onMove?: (file: DriveFile) => void;
  onTrash?: (file: DriveFile) => void;
  /** When true, selection delete permanently removes files (Trash view). */
  inTrashView?: boolean;
  operations?: DriveAPIOperations;
  batchStar?: (ids: string[]) => void;
  /** Opens the bulk tag dialog for the selection (#2402). */
  requestTagSelected?: (ids: string[]) => void;
  requestMoveSelected?: (ids: string[]) => void;
  requestDeleteSelected?: (ids: string[]) => void;
  /** Undo the latest queued trash mutation (toast or Cmd+Z). */
  onUndoQueuedAction?: () => boolean;
  /** When false, the header search field is hidden (e.g. offline without live search). */
  searchEnabled?: boolean;
  /** When set, enables Share in row action menus (parity with Drive home). */
  shareOperations?: DriveShareOperations;
  /** Current user handle — used for ShareDialog "Manage access" navigation. */
  username?: string;
  /** Extra row menu items per file, e.g. Save as Markdown on Word files (#1983). */
  extraFileActions?: (file: DriveFile) => DriveFileMenuAction[];
  /** Edit tags in a list row's Tags cell. */
  rowTagEditor?: RowTagEditor;
  /** Someone from outside sees no Tags column (Epic #2840). */
  showTagsColumn?: boolean;
};

/** Docs home search rows omit `mayShare`; resolve Share visibility for row overflow menus. */
export function resolveDocsHomeFileCanShare({
  shareEnabled,
  apiPath,
  isActive,
  fileMayShare,
  activeMayShare,
}: {
  shareEnabled: boolean;
  apiPath?: string;
  isActive: boolean;
  fileMayShare?: boolean;
  activeMayShare?: boolean;
}): boolean {
  if (!shareEnabled || !apiPath?.trim()) return false;
  const resolvedMayShare = isActive ? activeMayShare : fileMayShare;
  if (resolvedMayShare === false) return false;
  if (resolvedMayShare === true) return true;
  if (isActive) return false;
  return true;
}

export function DocsHomePane({
  labels,
  title,
  titlePrefix,
  headerFilter,
  headerPeople,
  isItemDisabled,
  emptyMessage,
  emptyIcon,
  emptyAction,
  files: unsortedFiles,
  loading,
  viewState = null,
  refreshing = false,
  loadingMore,
  hasMore,
  error,
  notice,
  offlinePendingSyncIds,
  offlineLabels,
  query,
  onQueryChange,
  viewMode,
  onViewModeChange,
  onLoadMore,
  onOpenFile,
  sidebarOpen,
  onToggleSidebar,
  starred,
  onStar,
  onDownload,
  onRename,
  onMove,
  onTrash,
  inTrashView = false,
  operations,
  batchStar,
  requestMoveSelected,
  requestTagSelected,
  requestDeleteSelected,
  onUndoQueuedAction,
  searchEnabled = true,
  shareOperations,
  username = "",
  extraFileActions,
  rowTagEditor,
  showTagsColumn = true,
}: DocsHomePaneProps) {
  const { sort, toggleSort } = useListSort({
    columns: DRIVE_LIST_SORT_COLUMNS,
    defaultSort: DOCS_HOME_DEFAULT_SORT,
    storageKey: DOCS_HOME_SORT_STORAGE_KEY,
  });
  // Sorted here so grid, list, and shift-range selection share one order.
  const files = useMemo(() => sortDriveFiles(unsortedFiles, sort), [sort, unsortedFiles]);

  const filesById = useMemo(() => {
    const map = new Map<string, DriveFile>();
    for (const file of files) map.set(file.id, file);
    return map;
  }, [files]);

  const isTouch = useIsTouch();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastTouchTapRef = useRef<{ id: string; at: number } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  const visibleIds = useMemo(() => files.map((file) => file.id), [files]);

  const { filePreviews, richPreviews } = useDriveGridPreviews({
    items: files,
    operations,
    enabled: viewMode === "grid",
  });

  const gridFilePreviews = useMemo(() => {
    const merged: Record<string, FilePreviewPayload> = {};
    for (const file of files) {
      const resolved = resolveGridFilePreview(filePreviews, richPreviews, file.id);
      if (resolved) merged[file.id] = resolved;
    }
    return merged;
  }, [filePreviews, richPreviews, files]);

  // Reuse Drive's shared list controller so select/drag/keyboard behave identically.
  const {
    selectedIds,
    selectionMode,
    handleSelect: listHandleSelect,
    enterSelectionFor,
    exitSelection,
    isItemDragging,
    itemDragHandlers,
    navigateListByKeyboard,
  } = useWorkspaceListController<DriveFile>({
    items: files,
    setItems: noopSetItems,
    visibleIds,
    activeId: activeId ?? "",
    setActiveId: (id) => setActiveId(id),
    onPrimarySelect: (id) => setActiveId(id),
    onMutationError: noop,
  });

  const openFile = useCallback((file: DriveFile) => onOpenFile(file), [onOpenFile]);

  // Mirror use-drive-list: single click selects; a quick second tap on touch opens.
  const handleSelect = useCallback(
    (id: string, event: ReactMouseEvent) => {
      if (isTouch && !selectionMode && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
        const now = Date.now();
        const lastTap = lastTouchTapRef.current;
        if (lastTap && lastTap.id === id && now - lastTap.at < 350) {
          const tapped = filesById.get(id);
          if (tapped) {
            lastTouchTapRef.current = null;
            openFile(tapped);
            return;
          }
        }
        lastTouchTapRef.current = { id, at: now };
      } else if (!isTouch) {
        lastTouchTapRef.current = null;
      }
      listHandleSelect(id, event);
    },
    [filesById, isTouch, listHandleSelect, openFile, selectionMode],
  );

  const requestDeleteSelection = useCallback(() => {
    if (selectedIds.length > 0 && requestDeleteSelected) {
      requestDeleteSelected(selectedIds);
      return;
    }
    if (!onTrash) return;
    const id = activeId;
    const target = id ? filesById.get(id) : undefined;
    if (target) onTrash(target);
  }, [activeId, filesById, onTrash, requestDeleteSelected, selectedIds]);

  const { selectionBar } = useDriveSelectionBar({
    labels: driveLabels,
    files,
    selectedIds,
    selectionMode,
    activeId,
    inTrashView,
    operations,
    zipName: title ?? labels.homeTitle,
    exitSelection,
    batchStar: () => batchStar?.(selectedIds),
    requestDeleteSelected: () => requestDeleteSelected?.(selectedIds),
    requestMoveSelected: () => requestMoveSelected?.(selectedIds),
    requestTagSelected: requestTagSelected ? () => requestTagSelected(selectedIds) : undefined,
  });

  useWorkspaceListKeyboardShortcuts({
    searchInputRef,
    selectedCount: selectedIds.length,
    onRequestDeleteSelection: requestDeleteSelection,
    onNavigateList: navigateListByKeyboard,
    onUndoQueuedAction: onUndoQueuedAction ?? noopUndo,
    onOpenActive: (focusedId) => {
      const file = filesById.get(focusedId ?? activeId ?? "");
      if (file && (focusedId || selectedIds.length <= 1)) openFile(file);
    },
    onRenameActive: onRename
      ? (focusedId) => {
          const file = filesById.get(focusedId ?? activeId ?? "");
          if (file && (focusedId || selectedIds.length <= 1)) onRename(file);
        }
      : undefined,
  });

  const shareDialog = useDriveShareDialog({ shareOperations, username });
  const activeFile = activeId ? filesById.get(activeId) : undefined;
  const needsActiveRightsFetch = Boolean(
    shareOperations &&
    activeFile?.apiPath &&
    (activeFile.mayShare === undefined || activeFile.mayManageStructure === undefined),
  );
  const { mayShare: fetchedActiveMayShare, mayManageStructure: fetchedActiveMayManageStructure } =
    useDriveShareMyRights({
      path: activeFile?.apiPath ?? "",
      operations: shareOperations,
      enabled: needsActiveRightsFetch,
    });
  const activeMayShare = activeFile?.mayShare ?? fetchedActiveMayShare;
  const activeMayManageStructure =
    activeFile?.mayManageStructure ?? fetchedActiveMayManageStructure;
  const shareEnabled = Boolean(shareOperations);

  const { openShareDialog } = shareDialog;
  const handleShare = useCallback(
    (file: DriveFile) => {
      if (!file.apiPath) return;
      openShareDialog(file.apiPath, file.title);
    },
    [openShareDialog],
  );

  const fileCanShare = useCallback(
    (file: DriveFile) =>
      resolveDocsHomeFileCanShare({
        shareEnabled,
        apiPath: file.apiPath,
        isActive: file.id === activeFile?.id,
        fileMayShare: file.mayShare,
        activeMayShare,
      }),
    [activeFile?.id, activeMayShare, shareEnabled],
  );

  const fileCanManageStructure = useCallback(
    (file: DriveFile) =>
      resolveDriveFileCanManageStructure(file.mayManageStructure, {
        isActive: file.id === activeFile?.id,
        activeMayManageStructure,
      }),
    [activeFile?.id, activeMayManageStructure],
  );

  // Stable while nothing it reads changes, so the memoised list rows skip a sync tick (#3270).
  const activeFileId = activeFile?.id;
  const activeAwareExtraFileActions = useMemo(
    () =>
      extraFileActions
        ? (file: DriveFile) =>
            extraFileActions(
              file.id === activeFileId && file.mayManageStructure === undefined
                ? { ...file, mayManageStructure: activeMayManageStructure }
                : file,
            )
        : undefined,
    [activeFileId, activeMayManageStructure, extraFileActions],
  );

  const sharedBrowserProps = {
    items: files,
    sort,
    onSort: toggleSort,
    selectedIds,
    starred: starred ?? {},
    labels: driveLabels,
    searchActive: false,
    inTrash: inTrashView,
    selectionMode,
    isTouch,
    showLocationColumn: true,
    isItemDragging,
    itemDragHandlers,
    folderDropZoneProps: noFolderDropZone,
    onSelect: handleSelect,
    onOpen: openFile,
    isItemDisabled,
    onLongPress: enterSelectionFor,
    onStar: onStar ?? noop,
    onDownload: onDownload ?? noop,
    onRename: onRename ?? noop,
    onMove: onMove ?? noop,
    onTrash: onTrash ?? noop,
    onShare: shareEnabled ? handleShare : undefined,
    fileCanShare: shareEnabled ? fileCanShare : undefined,
    fileCanManageStructure,
    offlinePendingSyncIds,
    offlineBadgeLabels: offlineLabels,
    extraFileActions: activeAwareExtraFileActions,
  };

  const gridBrowserProps = { ...sharedBrowserProps, filePreviews: gridFilePreviews };

  return (
    <section className="docs-home-pane">
      <div className="docs-home-pane__header">
        <ViewHeader
          title={title ?? labels.homeTitle}
          titlePrefix={titlePrefix}
          titleSuffix={headerPeople}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={onToggleSidebar}
          searchPlaceholder={searchEnabled ? labels.homeSearchPlaceholder : undefined}
          searchValue={searchEnabled ? query : undefined}
          onSearchInput={searchEnabled ? onQueryChange : undefined}
          searchInputRef={searchInputRef}
          actions={
            <div className="docs-home-pane__actions">
              {headerFilter}
              <ViewModeToggle
                value={viewMode}
                onChange={onViewModeChange}
                gridLabel={driveLabels.gridView}
                listLabel={driveLabels.listView}
              />
            </div>
          }
        />
      </div>
      {notice}

      <div className="docs-home-pane__body drive-workspace">
        <div
          className="docs-home-pane__scroll collection-state-host"
          aria-busy={refreshing || undefined}
        >
          {viewState === "pending" && files.length === 0 ? null : (loading ||
              viewState === "first-sync") &&
            files.length === 0 ? (
            <CollectionState variant="loading">{labels.homeLoading}</CollectionState>
          ) : viewState === "not-available" && files.length === 0 ? (
            <CollectionState icon={<CloudOff className="size-12" />}>
              <p role="status">{labels.homeNotSyncedOffline}</p>
              <p className="drive-main-pane__hint">{labels.homeNotSyncedOfflineHint}</p>
            </CollectionState>
          ) : error ? (
            <CollectionState icon={emptyIcon ?? <FileText className="size-12" />}>
              {error}
            </CollectionState>
          ) : files.length === 0 ? (
            <CollectionState
              icon={emptyIcon ?? <FileText className="size-12" />}
              action={emptyAction}
            >
              <p>{emptyMessage ?? labels.homeEmpty}</p>
            </CollectionState>
          ) : (
            <>
              {viewMode === "grid" ? (
                <DriveGridView {...gridBrowserProps} activeId={activeId} />
              ) : (
                <DriveListView
                  {...sharedBrowserProps}
                  activeId={activeId}
                  showKindColumn={false}
                  rowTagEditor={rowTagEditor}
                  showTagsColumn={showTagsColumn}
                  locationColumnLabel={labels.homeLocationColumn}
                />
              )}
              <DriveListLoadMore
                hasMore={hasMore}
                loadingMore={loadingMore}
                onLoadMore={onLoadMore}
                loadingLabel={labels.homeLoadingMore}
              />
            </>
          )}
        </div>
        {selectionBar}
      </div>

      {shareOperations ? (
        <ShareDialog
          path={shareDialog.shareDialog.path}
          title={shareDialog.shareDialog.title}
          open={shareDialog.shareDialog.open}
          onOpenChange={shareDialog.handleShareDialogOpenChange}
          shareOperations={shareOperations}
          dialogSurfaceClassName="docs-dialog-surface"
        />
      ) : null}
    </section>
  );
}
