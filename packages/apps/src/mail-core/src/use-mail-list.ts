import { baseThreadId, baseThreadIds, messageRows } from "@/mail-core/src/mail-list-model";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { blurWorkspaceDetailEditor } from "@/hooks/blur-workspace-detail-editor";
import { useIsTouch } from "@/hooks/use-is-touch";
import { useWorkspaceListController } from "@/hooks/use-workspace-list-controller";
import type { MailThread } from "@/lib/models/mail-types";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

const WRITE_QUEUE_DELAY_MS = 2500;

export type UseMailListArgs = {
  shell: MailShellState;
  initialThreadId?: string;
  onThreadChange?: (threadId: string) => void;
  /** Runs once when a thread is opened by the user (marks it read). */
  onOpened?: (threadId: string) => void;
};

/** Selection, the open thread, keyboard navigation and the mobile detail overlay. */
export function useMailList({ shell, initialThreadId, onThreadChange, onOpened }: UseMailListArgs) {
  const {
    threads,
    setThreads,
    visibleThreads,
    viewThreads,
    searching,
    view,
    threaded,
    workspaceLayoutRef,
  } = shell;
  const [activeId, setActiveId] = useState(initialThreadId ?? "");
  const isTouch = useIsTouch();
  const lastNotifiedRef = useRef<string>(activeId);
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  const notifyThreadChange = useCallback(
    (threadId: string) => {
      if (lastNotifiedRef.current === threadId) return;
      lastNotifiedRef.current = threadId;
      onThreadChange?.(threadId);
    },
    [onThreadChange],
  );

  const openMobileDetail = useCallback(
    (threadId?: string) => {
      const during =
        threadId === undefined
          ? undefined
          : () => {
              setActiveId(threadId);
              notifyThreadChange(threadId);
            };
      const handle = workspaceLayoutRef.current;
      if (handle) {
        handle.openMobileDetail(during);
        return;
      }
      void during?.();
    },
    [notifyThreadChange, workspaceLayoutRef],
  );

  const listItems = useMemo(() => (threaded ? threads : messageRows(threads)), [threaded, threads]);
  const visibleIds = useMemo(() => visibleThreads.map((thread) => thread.id), [visibleThreads]);

  const list = useWorkspaceListController<MailThread>({
    items: listItems,
    setItems: setThreads as never,
    visibleIds,
    activeId,
    setActiveId,
    initialId: initialThreadId,
    onPrimarySelect: (id) => {
      blurWorkspaceDetailEditor();
      openMobileDetail(id);
      onOpenedRef.current?.(id);
    },
    onNavigateToId: (id) => {
      blurWorkspaceDetailEditor();
      openMobileDetail();
      if (id) onOpenedRef.current?.(id);
    },
    onMutationError: shell.showMutationError,
    queueDelayMs: WRITE_QUEUE_DELAY_MS,
  });
  const { selectedIds, setSelectedIds, setSelectionMode, selectSingle } = list;

  const closeMobileDetail = useCallback(() => {
    const during = () => {
      setActiveId("");
      setSelectedIds([]);
      setSelectionMode(false);
      notifyThreadChange("");
    };
    const handle = workspaceLayoutRef.current;
    if (handle) {
      handle.closeMobileDetail(during);
      return;
    }
    void during();
  }, [notifyThreadChange, setSelectedIds, setSelectionMode, workspaceLayoutRef]);

  // A new view starts with nothing open.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // Compared with the last view, not "skip the first run": StrictMode runs effects twice and
  // a dependency can change without the view changing; either closed the thread of a reload.
  const lastViewRef = useRef(view);
  useEffect(() => {
    if (lastViewRef.current === view) return;
    lastViewRef.current = view;
    setActiveId("");
    setSelectedIds([]);
    setSelectionMode(false);
    notifyThreadChange("");
  }, [view, notifyThreadChange, setSelectedIds, setSelectionMode]);

  // The open thread left the view (archived, deleted, snoozed…): close it. Only once it was
  // in the view: after a reload the list starts empty and fills in a moment later.
  const shownRef = useRef("");
  const dataThreadsRef = useRef(shell.data.threads);
  useEffect(() => {
    const id = activeIdRef.current;
    // New scoped data: the shell copies it into `viewThreads` in its own effect, one render later.
    if (dataThreadsRef.current !== shell.data.threads) {
      dataThreadsRef.current = shell.data.threads;
      return;
    }
    // No account kept (the filter keeps no mailbox): the thread is hidden, not gone.
    if (!id || searching || shell.data.accounts.length === 0) return;
    const baseId = baseThreadId(id);
    if (viewThreads.some((thread) => thread.id === baseId)) {
      shownRef.current = id;
      return;
    }
    if (shownRef.current === id) {
      setActiveId("");
      setSelectedIds((prev) => prev.filter((selected) => selected !== id));
      notifyThreadChange("");
      workspaceLayoutRef.current?.closeMobileDetail();
    }
  }, [
    viewThreads,
    searching,
    shell.data.accounts.length,
    shell.data.threads,
    notifyThreadChange,
    setSelectedIds,
    workspaceLayoutRef,
  ]);

  const active = useMemo(
    () => threads.find((thread) => thread.id === baseThreadId(activeId)) ?? null,
    [threads, activeId],
  );

  return {
    ...list,
    handleSelect: list.handleSelect as (id: string, e: ReactMouseEvent) => void,
    activeId,
    setActiveId,
    active,
    /** Thread ids behind the selection (rows are messages when conversations are off). */
    selectedThreadIds: baseThreadIds(list.selectedIds),
    activeThreadId: baseThreadId(activeId),
    isTouch,
    openMobileDetail,
    closeMobileDetail,
    selectSingle,
    selectedIds,
  };
}

export type MailListState = ReturnType<typeof useMailList>;
