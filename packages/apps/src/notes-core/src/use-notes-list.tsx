import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { blurWorkspaceDetailEditor } from "@/hooks/blur-workspace-detail-editor";
import { useIsTouch } from "@/hooks/use-is-touch";
import { useWorkspaceListController } from "@/hooks/use-workspace-list-controller";
import type { Note } from "@/lib/models/note";
import { afterViewTransition } from "@/lib/view-transition";
import { useNotesVisibleList } from "./use-notes-visible-list";
import type { NotesShellState } from "./use-notes-shell";
import { useOpenNote } from "./use-open-note";

const WRITE_QUEUE_DELAY_MS = 2500;

export type UseNotesListArgs = {
  shell: NotesShellState;
  initialNoteId?: string;
  onNoteChange?: (noteId: string) => void;
};

export function useNotesList({ shell, initialNoteId, onNoteChange }: UseNotesListArgs) {
  const {
    notes,
    setNotes,
    view,
    workspaceLayoutRef,
    listLoading,
    data,
    showMutationError,
    notebookCollections,
  } = shell;

  const [activeId, setActiveId] = useState<string>(() => initialNoteId ?? "");
  const isTouch = useIsTouch();
  const lastNotifiedNoteRef = useRef<string | null>(null);

  const notifyNoteChange = useCallback(
    (noteId: string) => {
      if (lastNotifiedNoteRef.current === noteId) return;
      lastNotifiedNoteRef.current = noteId;
      // History writes inside startViewTransition are dropped on iOS / Chrome,
      // so wait until the overlay snapshot callback finishes.
      afterViewTransition(() => {
        onNoteChange?.(noteId);
      });
    },
    [onNoteChange],
  );

  const openMobileDetail = useCallback(
    (noteId?: string) => {
      const during =
        noteId === undefined
          ? undefined
          : () => {
              setActiveId(noteId);
              notifyNoteChange(noteId);
            };
      const handle = workspaceLayoutRef.current;
      if (handle) {
        handle.openMobileDetail(during);
        return;
      }
      void during?.();
    },
    [notifyNoteChange, workspaceLayoutRef],
  );

  useEffect(() => {
    if (!initialNoteId) return;
    workspaceLayoutRef.current?.openMobileDetail();
  }, [initialNoteId, workspaceLayoutRef]);

  const noteSyncedRef = useRef(false);
  useEffect(() => {
    if (!noteSyncedRef.current) {
      noteSyncedRef.current = true;
      lastNotifiedNoteRef.current = activeId;
      return;
    }
    // Include local-* temp ids: offline creates often keep that prefix until
    // (or after) sync, and skipping them left All/Starred selection without a
    // path update. Remap still fires onNoteChange again with the server id.
    notifyNoteChange(activeId);
  }, [activeId, notifyNoteChange]);

  const { visibleNotes, listSort, setListSort } = useNotesVisibleList(shell);

  const visibleIds = useMemo(() => visibleNotes.map((n) => n.id), [visibleNotes]);

  const {
    selectedIds,
    setSelectedIds,
    selectionMode,
    setSelectionMode,
    handleSelect,
    enterSelectionFor,
    exitSelection,
    selectSingle,
    beginOptimisticUpdate,
    isItemDragging,
    itemDragHandlers,
    sidebarDropZoneProps,
    queueMutation,
    undoLatest,
    navigateListByKeyboard,
  } = useWorkspaceListController<Note>({
    items: notes,
    setItems: setNotes,
    visibleIds,
    activeId,
    setActiveId,
    initialId: initialNoteId,
    onPrimarySelect: (id) => {
      blurWorkspaceDetailEditor();
      openMobileDetail(id);
    },
    onNavigateToId: () => {
      blurWorkspaceDetailEditor();
      openMobileDetail();
    },
    onMutationError: showMutationError,
    queueDelayMs: WRITE_QUEUE_DELAY_MS,
  });

  const closeMobileDetail = useCallback(() => {
    const during = () => {
      setActiveId("");
      setSelectedIds([]);
      setSelectionMode(false);
      notifyNoteChange("");
    };
    const handle = workspaceLayoutRef.current;
    if (handle) {
      handle.closeMobileDetail(during);
      return;
    }
    void during();
  }, [notifyNoteChange, setSelectedIds, setSelectionMode, workspaceLayoutRef]);

  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  // A URL change selects only its note; one catching up with Shift+Arrow keeps the selection.
  useEffect(() => {
    if (initialNoteId === undefined || (initialNoteId && initialNoteId === activeIdRef.current))
      return;
    setActiveId(initialNoteId);
    if (initialNoteId) {
      selectSingle(initialNoteId);
    } else {
      setSelectedIds([]);
      setSelectionMode(false);
    }
  }, [initialNoteId, selectSingle, setActiveId, setSelectedIds, setSelectionMode]);

  // Sidebar selectView clears activeId first, so this still resets to empty.
  // Notebook move keeps activeId so the same note stays selected after the
  // destination view (and URL) catch up.
  useEffect(() => {
    const id = activeIdRef.current;
    if (id) {
      selectSingle(id);
      setSelectionMode(false);
    } else {
      setSelectedIds([]);
      setSelectionMode(false);
    }
  }, [selectSingle, setSelectedIds, setSelectionMode, view]);

  const { active, activeAccessLost } = useOpenNote({
    activeId,
    setActiveId,
    notes,
    dataNotes: data.notes,
    listLoading,
    notebookCollections,
  });

  return {
    activeId,
    setActiveId,
    active,
    /** `active` left the list with its notebook: this account lost access to it. */
    activeAccessLost,
    visibleNotes,
    listSort,
    setListSort,
    selectedIds,
    setSelectedIds,
    selectionMode,
    setSelectionMode,
    handleSelect: handleSelect as (id: string, e: ReactMouseEvent) => void,
    enterSelectionFor,
    exitSelection,
    selectSingle,
    isTouch,
    isItemDragging,
    itemDragHandlers,
    sidebarDropZoneProps,
    queueMutation,
    undoLatest,
    navigateListByKeyboard,
    beginOptimisticUpdate,
    openMobileDetail,
    closeMobileDetail,
  };
}

export type NotesListState = ReturnType<typeof useNotesList>;
