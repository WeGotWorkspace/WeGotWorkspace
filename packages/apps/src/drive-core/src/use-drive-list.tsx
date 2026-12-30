import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePersistedDriveViewMode } from "@/drive-core/src/use-persisted-drive-view-mode";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useIsTouch } from "@/hooks/use-is-touch";
import { useSelectionResetOnKeyChange } from "@/hooks/use-selection-reset-on-key-change";
import { useWorkspaceListController } from "@/hooks/use-workspace-list-controller";
import { useDriveVisibleItems } from "@/drive-core/src/use-drive-visible-items";
import { useListSort } from "@/hooks/use-list-sort";
import {
  DRIVE_LIST_DEFAULT_SORT,
  DRIVE_LIST_SORT_COLUMNS,
  DRIVE_LIST_SORT_STORAGE_KEY,
  sortDriveFiles,
} from "@/drive-core/src/drive-list-sort";
import type { DriveFile } from "@/lib/files/drive-models";
import { uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import type { DriveShellState } from "@/drive-core/src/use-drive-shell";
import { useDriveGridPreviews } from "@/drive-core/src/use-drive-grid-previews";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import { isSheetsFilePath } from "@/lib/files/file-home-kind";
import { isDocsEditorPreviewFile } from "@/lib/file-preview/file-preview-utils";

const WRITE_QUEUE_DELAY_MS = 2500;
/** List view shows no thumbnails: only the detail file's preview loads. */
const NO_TILES_IN_VIEW: ReadonlySet<string> = new Set();

export type UseDriveListArgs = {
  shell: DriveShellState;
  onOpenDocsFile?: (apiPath: string) => void;
};

export function useDriveList({ shell, onOpenDocsFile }: UseDriveListArgs) {
  const {
    files,
    setFiles,
    liveSearchResults,
    currentUsername,
    operations,
    viewResetKey,
    selectView,
  } = shell;

  const { showError } = useAppToast();
  const showMutationError = useCallback(
    (fallback = "Could not sync this change. Please try again.") => showError(fallback),
    [showError],
  );

  const [activeId, setActiveId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [viewMode, setViewMode] = usePersistedDriveViewMode("grid");
  // Empty until the grid reports its tiles on screen; `null` = visibility unknown (load all).
  const [tilesInView, setTilesInView] = useState<ReadonlySet<string> | null>(NO_TILES_IN_VIEW);
  const recentOpenRef = useRef<{ key: string; at: number } | null>(null);
  const isTouch = useIsTouch();
  const lastTouchTapRef = useRef<{ id: string; at: number } | null>(null);

  const { sort: listSort, toggleSort: toggleListSort } = useListSort({
    columns: DRIVE_LIST_SORT_COLUMNS,
    defaultSort: DRIVE_LIST_DEFAULT_SORT,
    storageKey: DRIVE_LIST_SORT_STORAGE_KEY,
  });
  // Sort at the source so grid, list, and shift-range selection share one order.
  const { items: unsortedVisibleItems, typeFilterState } = useDriveVisibleItems(shell);
  const visibleItems = useMemo(
    () => sortDriveFiles(unsortedVisibleItems, listSort),
    [listSort, unsortedVisibleItems],
  );

  const visibleIds = useMemo(() => visibleItems.map((file) => file.id), [visibleItems]);

  const {
    selectedIds,
    setSelectedIds,
    selectionMode,
    setSelectionMode,
    handleSelect: listHandleSelect,
    enterSelectionFor,
    exitSelection,
    isItemDragging,
    itemDragHandlers,
    sidebarDropZoneProps,
    beginOptimisticUpdate,
    queueMutation,
    undoLatest,
    navigateListByKeyboard,
  } = useWorkspaceListController<DriveFile>({
    items: files,
    setItems: setFiles,
    visibleIds,
    activeId: activeId ?? "",
    setActiveId: (id) => setActiveId(id),
    onPrimarySelect: (id) => setActiveId(id),
    onMutationError: showMutationError,
    queueDelayMs: WRITE_QUEUE_DELAY_MS,
  });

  useSelectionResetOnKeyChange({
    resetKey: viewResetKey,
    setSelectedIds,
    setSelectionMode,
  });

  useEffect(() => {
    setActiveId(null);
    setDetailOpen(false);
    lastTouchTapRef.current = null;
  }, [viewResetKey]);

  // Shared with me and Starred list items that are not in the current folder.
  const fileById = useCallback(
    (id: string) =>
      [...(liveSearchResults ?? []), ...files, ...visibleItems].find((f) => f.id === id) ?? null,
    [files, liveSearchResults, visibleItems],
  );

  const active = activeId ? fileById(activeId) : null;

  const detailPreviewFile = active && (detailOpen || viewMode === "list") ? active : null;

  const { filePreviews, richPreviews } = useDriveGridPreviews({
    items: visibleItems,
    operations,
    enabled: viewMode === "grid" || detailOpen,
    extraFile: detailPreviewFile,
    tilesInView: viewMode === "grid" ? tilesInView : NO_TILES_IN_VIEW,
  });

  const openFile = (f: DriveFile) => {
    const openKey = f.apiPath ?? `${f.parent}/${f.title}`;
    const now = Date.now();
    const recent = recentOpenRef.current;
    if (recent && recent.key === openKey && now - recent.at < 700) {
      return;
    }
    recentOpenRef.current = { key: openKey, at: now };

    if (f.kind === "folder") {
      if (f.apiPath) {
        selectView({ type: "folder", path: uiPathFromApiPath(f.apiPath, currentUsername) });
      } else {
        const next = f.parent === "" ? f.title : `${f.parent}/${f.title}`;
        selectView({ type: "folder", path: next });
      }
      return;
    }

    if (
      f.apiPath &&
      onOpenDocsFile &&
      (isDocsEditorPreviewFile(f.title, f.apiPath) ||
        isDocsCollabEditablePath(f.apiPath) ||
        isSheetsFilePath(f.apiPath))
    ) {
      onOpenDocsFile(f.apiPath);
      return;
    }

    setActiveId(f.id);
    setSelectedIds([f.id]);
    setDetailOpen(true);
  };

  const openDocsEditorFile = useCallback(
    (f: DriveFile) => {
      if (f.apiPath && onOpenDocsFile && isDocsEditorPreviewFile(f.title, f.apiPath)) {
        onOpenDocsFile(f.apiPath);
      }
    },
    [onOpenDocsFile],
  );

  const handleSelect = useCallback(
    (id: string, e: ReactMouseEvent) => {
      if (isTouch && !selectionMode && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        const now = Date.now();
        const lastTap = lastTouchTapRef.current;
        if (lastTap && lastTap.id === id && now - lastTap.at < 350) {
          const tappedItem = visibleItems.find((file) => file.id === id);
          if (tappedItem) {
            lastTouchTapRef.current = null;
            openFile(tappedItem);
            return;
          }
        }
        lastTouchTapRef.current = { id, at: now };
      } else if (!isTouch) {
        lastTouchTapRef.current = null;
      }
      listHandleSelect(id, e);
    },
    [isTouch, listHandleSelect, openFile, selectionMode, visibleItems],
  );

  const dropZoneProps = sidebarDropZoneProps;

  return {
    ...typeFilterState,
    setTilesInView,
    activeId,
    setActiveId,
    selectedIds,
    setSelectedIds,
    detailOpen,
    setDetailOpen,
    selectionMode,
    setSelectionMode,
    viewMode,
    setViewMode,
    visibleItems,
    listSort,
    toggleListSort,
    active,
    filePreviews,
    richPreviews,
    isTouch,
    openFile,
    openDocsEditorFile,
    handleSelect,
    enterSelectionFor,
    exitSelection,
    fileById,
    isItemDragging,
    itemDragHandlers,
    sidebarDropZoneProps,
    dropZoneProps,
    beginOptimisticUpdate,
    queueMutation,
    undoLatest,
    navigateListByKeyboard,
  };
}

export type DriveListState = ReturnType<typeof useDriveList>;
