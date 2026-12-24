import { useCallback, useEffect, useRef } from "react";
import { useWorkspaceListKeyboardShortcuts } from "@/hooks/use-workspace-list-keyboard-shortcuts";
import type { MailAPIOperations, MailMessage, MailUIData } from "@/lib/models/mail-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { useMailCompose } from "@/mail-core/src/use-mail-compose";
import { useMailList } from "@/mail-core/src/use-mail-list";
import { useMailMutations } from "@/mail-core/src/use-mail-mutations";
import { useMailShell } from "@/mail-core/src/use-mail-shell";
import { useMailShortcuts } from "@/mail-core/src/use-mail-shortcuts";

export type UseMailControllerArgs = {
  data: MailUIData;
  session: WorkspaceSession;
  labels?: Partial<MailUILabels>;
  operations?: MailAPIOperations;
  now?: Date;
  initialView?: string;
  initialThreadId?: string;
  onViewChange?: (view: string) => void;
  onThreadChange?: (threadId: string) => void;
};

/** Mail workspace controller: shell state, list and selection, thread actions, compose. */
export function useMailController(args: UseMailControllerArgs) {
  const shell = useMailShell(args);
  // The list marks a thread read when it opens; the action lives in the mutations slice.
  const openedRef = useRef<(id: string) => void>(() => {});
  const list = useMailList({
    shell,
    initialThreadId: args.initialThreadId,
    onThreadChange: args.onThreadChange,
    onOpened: (id) => openedRef.current(id),
  });
  const mutations = useMailMutations({ shell, list });
  openedRef.current = mutations.markOpenedRead;
  const composer = useMailCompose({ shell, list });
  useMailThreadBodies(shell, list.activeThreadId);

  const selectView = useCallback(
    (next: string) => {
      shell.setSearchQuery("");
      shell.setView(next);
    },
    [shell],
  );

  const answer = (mode: "reply" | "replyAll" | "forward") => {
    if (list.active) composer.openAnswer(mode, list.active);
  };

  useWorkspaceListKeyboardShortcuts({
    searchInputRef: shell.searchInputRef,
    selectedCount: list.selectedIds.length,
    selectionMode: list.selectionMode,
    onRequestDeleteSelection: () => mutations.deleteThreads(),
    onNavigateList: list.navigateListByKeyboard,
    onUndoQueuedAction: list.undoLatest,
  });
  useMailShortcuts(
    {
      compose: () => composer.openNew(),
      archive: () => mutations.archive(),
      trash: () => mutations.deleteThreads(),
      star: () => {
        const [id] = mutations.targetIds();
        if (id) mutations.toggleStar(id);
      },
      reply: () => answer("reply"),
      replyAll: () => answer("replyAll"),
      forward: () => answer("forward"),
      toggleRead: () => mutations.toggleRead(),
    },
    composer.compose === null,
  );

  return { shell, list, mutations, composer, selectView };
}

export type MailControllerState = ReturnType<typeof useMailController>;

/**
 * A backend whose list carries only previews loads the bodies of a conversation when it opens
 * (#401). The answer replaces the conversation in place; a failure leaves the preview.
 */
function useMailThreadBodies(shell: ReturnType<typeof useMailShell>, activeId: string) {
  const { operations, setThreads } = shell;
  const loadThread = operations?.loadThread;
  // A conversation opened from the URL on a reload is asked for before the backend has its list;
  // that answer is empty. Ask again once the conversation is in the list.
  const open = shell.threads.find((thread) => thread.id === activeId);
  const listed = open !== undefined;
  const messages = open?.messages;
  // The messages this hook put in the list. When something else replaces them (a Team/Project
  // filter copies the previews back in), the body is asked for again.
  const loadedMessages = useRef<MailMessage[] | null>(null);
  useEffect(() => {
    if (!activeId || !loadThread || !listed) return undefined;
    if (messages && messages === loadedMessages.current) return undefined;
    let cancelled = false;
    void loadThread(activeId)
      .then((loaded) => {
        if (cancelled || !loaded) return;
        loadedMessages.current = loaded.messages;
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === loaded.id ? { ...loaded, snoozedUntil: thread.snoozedUntil } : thread,
          ),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeId, listed, messages, loadThread, setThreads]);
}
