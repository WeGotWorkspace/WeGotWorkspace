import { baseThreadId, baseThreadIds } from "@/mail-core/src/mail-list-model";
import { mailboxLabel } from "@/mail-core/src/mail-mailbox-tree";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  Clock,
  FolderInput,
  Inbox,
  Mail,
  MailOpen,
  OctagonAlert,
  Star,
  StarOff,
  Tag,
  Trash2,
} from "lucide-react";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useWorkspaceSelectionPresentation } from "@/hooks/use-workspace-list-controller";
import type { WorkspaceActionButton } from "@/hooks/workspace-list-controller-types";
import type {
  MailMailbox,
  MailMailboxRole,
  MailThread,
  MailThreadPatch,
} from "@/lib/models/mail-types";
import { buildPermanentDeleteDescription } from "@/lib/workspace/destructive-dialog";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";
import {
  applyThreadPatch,
  inversePatch,
  threadUnread,
  undoThreadPatch,
} from "@/mail-core/src/mail-thread-utils";

type Change = { before: MailThread; patch: MailThreadPatch };

/** Thread-level actions. Each applies at once, goes to the backend, and can be undone from its toast. */
export function useMailMutations({ shell, list }: { shell: MailShellState; list: MailListState }) {
  const { L, mailboxes, operations, threads, setThreads, show } = shell;
  const { queueMutation, selectedThreadIds: selectedIds, activeThreadId: activeId } = list;
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  /** Conversations the Move to… dialog is open for. */
  const [moveIds, setMoveIds] = useState<string[] | null>(null);

  const mailboxIdOf = useCallback(
    (thread: MailThread, role: MailMailboxRole) =>
      mailboxes.find((mailbox) => mailbox.accountId === thread.accountId && mailbox.role === role)
        ?.id,
    [mailboxes],
  );
  const roleOfThread = useCallback(
    (thread: MailThread) => mailboxes.find((mailbox) => mailbox.id === thread.mailboxId)?.role,
    [mailboxes],
  );

  /** The conversations an action applies to: the selection, else the open one. */
  const targetIds = useCallback(
    () => (selectedIds.length > 0 ? selectedIds : activeId ? [activeId] : []),
    [selectedIds, activeId],
  );

  const applyChange = useCallback(
    (
      rowIds: string[],
      build: (thread: MailThread) => MailThreadPatch | null,
      kind: string,
      toastMessage: string,
      icon?: ReactNode,
    ) => {
      const ids = baseThreadIds(rowIds);
      const changes: Change[] = [];
      for (const id of ids) {
        const before = threads.find((thread) => thread.id === id);
        const patch = before ? build(before) : null;
        if (before && patch) changes.push({ before, patch });
      }
      if (changes.length === 0) return;
      const byId = new Map(changes.map((change) => [change.before.id, change]));
      setThreads((prev) =>
        prev.map((thread) => {
          const change = byId.get(thread.id);
          return change ? applyThreadPatch(thread, change.patch) : thread;
        }),
      );
      queueMutation({
        key: `mail:${kind}:${changes.map((change) => change.before.id).join(",")}`,
        toastMessage,
        icon,
        execute: async () => {
          for (const { before, patch } of changes) {
            await operations?.updateThreads?.([before.id], patch);
          }
        },
        revert: async () => {
          for (const { before, patch } of changes) {
            await operations?.updateThreads?.([before.id], inversePatch(before, patch));
          }
        },
        undo: () =>
          setThreads((prev) =>
            prev.map((thread) => {
              const change = byId.get(thread.id);
              return change ? undoThreadPatch(thread, change.before, change.patch) : thread;
            }),
          ),
        undoToastMessage: L.toastUndone,
      });
    },
    [L.toastUndone, operations, queueMutation, setThreads, threads],
  );

  const removeForever = useCallback(
    (rowIds: string[]) => {
      const ids = baseThreadIds(rowIds);
      const removed = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      if (removed.length === 0) return;
      setThreads((prev) => prev.filter((thread) => !ids.includes(thread.id)));
      queueMutation({
        key: `mail:delete:${ids.join(",")}`,
        irreversible: true,
        toastMessage: L.toastDeleted(removed.length),
        icon: <Trash2 className="size-4" />,
        execute: async () => {
          await operations?.deleteThreads?.(removed.map((thread) => thread.id));
        },
        undo: () => setThreads((prev) => [...removed, ...prev]),
        undoToastMessage: L.toastUndone,
      });
    },
    [L, operations, queueMutation, setThreads, threads],
  );

  const moveToRole = useCallback(
    (ids: string[], role: MailMailboxRole, toast: (count: number) => string, icon: ReactNode) => {
      applyChange(
        ids,
        (thread) => {
          const mailboxId = mailboxIdOf(thread, role);
          return mailboxId && mailboxId !== thread.mailboxId ? { mailboxId } : null;
        },
        `move-${role}`,
        toast(ids.length),
        icon,
      );
    },
    [applyChange, mailboxIdOf],
  );

  /** A conversation dropped on a mailbox row of the sidebar. */
  const moveToMailbox = useCallback(
    (ids: string[], mailbox: MailMailbox) =>
      applyChange(
        ids,
        (thread) =>
          thread.accountId === mailbox.accountId && thread.mailboxId !== mailbox.id
            ? { mailboxId: mailbox.id }
            : null,
        `move-${mailbox.id}`,
        L.toastMoved(mailboxLabel(mailbox, L)),
        <Inbox className="size-4" />,
      ),
    [L, applyChange],
  );

  const archive = useCallback(
    (ids = targetIds()) =>
      moveToRole(ids, "archive", L.toastArchived, <Archive className="size-4" />),
    [L.toastArchived, moveToRole, targetIds],
  );
  const moveToInbox = useCallback(
    (ids = targetIds()) =>
      moveToRole(ids, "inbox", L.toastMovedToInbox, <Inbox className="size-4" />),
    [L.toastMovedToInbox, moveToRole, targetIds],
  );
  const markSpam = useCallback(
    (ids = targetIds()) =>
      moveToRole(ids, "spam", L.toastSpam, <OctagonAlert className="size-4" />),
    [L.toastSpam, moveToRole, targetIds],
  );
  const notSpam = useCallback(
    (ids = targetIds()) => moveToRole(ids, "inbox", L.toastNotSpam, <Inbox className="size-4" />),
    [L.toastNotSpam, moveToRole, targetIds],
  );

  /** In Trash a delete is final and asks first; elsewhere it moves to Trash. */
  const deleteThreads = useCallback(
    (ids = targetIds()) => {
      const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      if (rows.length === 0) return;
      if (rows.every((thread) => roleOfThread(thread) === "trash")) {
        requestConfirm({
          title: L.deleteForeverTitle(rows.length),
          description: buildPermanentDeleteDescription({
            leadIn: L.dialogPermanentDeleteLeadIn,
            target: L.deleteForeverTarget(rows.length),
            suffix: L.dialogDeleteConfirmSuffix,
          }),
          confirmLabel: L.dialogDelete,
          cancelLabel: L.dialogCancel,
          variant: "destructive",
          onConfirm: () => removeForever(rows.map((thread) => thread.id)),
        });
        return;
      }
      moveToRole(ids, "trash", L.toastDeleted, <Trash2 className="size-4" />);
    },
    [L, moveToRole, removeForever, requestConfirm, roleOfThread, targetIds, threads],
  );

  const toggleStar = useCallback(
    (rowId: string) => {
      const id = baseThreadId(rowId);
      const thread = threads.find((row) => row.id === id);
      if (!thread) return;
      const starred = !thread.starred;
      applyChange(
        [id],
        () => ({ starred }),
        "star",
        starred ? L.toastStarred : L.toastUnstarred,
        starred ? <Star className="size-4" fill="currentColor" /> : <StarOff className="size-4" />,
      );
    },
    [L.toastStarred, L.toastUnstarred, applyChange, threads],
  );
  const starSelection = useCallback(() => {
    const ids = targetIds();
    const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
    const starred = !rows.every((thread) => thread.starred);
    applyChange(
      ids,
      (thread) => (thread.starred === starred ? null : { starred }),
      "star",
      starred ? L.toastStarred : L.toastUnstarred,
      starred ? <Star className="size-4" fill="currentColor" /> : <StarOff className="size-4" />,
    );
  }, [L.toastStarred, L.toastUnstarred, applyChange, targetIds, threads]);

  const setRead = useCallback(
    (ids: string[], read: boolean) => {
      applyChange(
        ids,
        (thread) => (threadUnread(thread) === !read ? null : { read }),
        read ? "read" : "unread",
        read ? L.toastRead(ids.length) : L.toastUnread(ids.length),
        read ? <MailOpen className="size-4" /> : <Mail className="size-4" />,
      );
    },
    [L, applyChange],
  );
  const toggleRead = useCallback(
    (ids = targetIds()) => {
      const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      setRead(ids, rows.some(threadUnread));
    },
    [setRead, targetIds, threads],
  );

  const snooze = useCallback(
    (ids: string[], until: Date | null) => {
      applyChange(
        ids,
        (thread) => ({
          snoozedUntil: until ? until.toISOString() : null,
          mailboxId: thread.mailboxId,
        }),
        "snooze",
        until ? L.toastSnoozed(formatListDateTime(until.toISOString())) : L.toastSnoozeRemoved,
        <Clock className="size-4" />,
      );
    },
    [L, applyChange],
  );

  const toggleTag = useCallback(
    (ids: string[], tag: string) => {
      const rows = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      const add = !rows.every((thread) => thread.tags.includes(tag));
      applyChange(
        ids,
        (thread) => {
          const has = thread.tags.includes(tag);
          if (has === add) return null;
          return { tags: add ? [...thread.tags, tag] : thread.tags.filter((item) => item !== tag) };
        },
        "tag",
        L.toastTagsChanged,
        <Tag className="size-4" />,
      );
    },
    [L.toastTagsChanged, applyChange, threads],
  );

  /** Opening a thread marks it read, without a toast. */
  const markOpenedRead = useCallback(
    (rowId: string) => {
      const id = baseThreadId(rowId);
      const before = threads.find((thread) => thread.id === id);
      if (!before || !threadUnread(before)) return;
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === id ? applyThreadPatch(thread, { read: true }) : thread,
        ),
      );
      void operations?.updateThreads?.([id], { read: true });
    },
    [operations, setThreads, threads],
  );

  const openMoveDialog = useCallback(
    (ids = targetIds()) => {
      const rows = baseThreadIds(ids);
      if (rows.length > 0) setMoveIds(rows);
    },
    [targetIds],
  );
  const closeMoveDialog = useCallback(() => setMoveIds(null), []);

  const selectionActionButtons = useMemo<WorkspaceActionButton[]>(() => {
    // One button each, like the detail bar: it offers what a click will do to the selection.
    const rows = threads.filter((thread) => baseThreadIds(targetIds()).includes(thread.id));
    const anyUnread = rows.some(threadUnread);
    const allStarred = rows.length > 0 && rows.every((thread) => thread.starred);
    return [
      { label: L.archive, icon: <Archive />, onClick: () => archive() },
      { label: L.delete, icon: <Trash2 />, onClick: () => deleteThreads(), severity: "danger" },
      {
        label: anyUnread ? L.markRead : L.markUnread,
        icon: anyUnread ? <MailOpen /> : <Mail />,
        onClick: () => setRead(targetIds(), anyUnread),
      },
      { label: allStarred ? L.unstar : L.star, icon: <Star />, onClick: starSelection },
      { label: L.moveToEllipsis, icon: <FolderInput />, onClick: () => openMoveDialog() },
    ];
  }, [L, openMoveDialog, archive, deleteThreads, setRead, starSelection, targetIds, threads]);
  const { selectionBarButtons, selectionBar } = useWorkspaceSelectionPresentation({
    selectedIds,
    selectionMode: list.selectionMode,
    activeId,
    exitSelection: list.exitSelection,
    actionButtons: selectionActionButtons,
    doneLabel: L.selectionDone,
    floatingClassName: "md:hidden",
  });

  return {
    confirmDialog,
    targetIds,
    archive,
    moveToMailbox,
    moveIds,
    openMoveDialog,
    closeMoveDialog,
    moveToInbox,
    markSpam,
    notSpam,
    deleteThreads,
    toggleStar,
    setRead,
    toggleRead,
    snooze,
    toggleTag,
    markOpenedRead,
    selectionBarButtons,
    selectionBar,
    show,
  };
}

export type MailMutationsState = ReturnType<typeof useMailMutations>;
