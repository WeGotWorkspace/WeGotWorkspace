import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  FolderInput,
  Inbox,
  Mail,
  MailOpen,
  OctagonAlert,
  Star,
  Trash2,
} from "lucide-react";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useWorkspaceSelectionPresentation } from "@/hooks/use-workspace-list-controller";
import type { WorkspaceActionButton } from "@/hooks/workspace-list-controller-types";
import type { MailMailbox, MailMailboxRole, MailThread } from "@/lib/models/mail-types";
import { buildPermanentDeleteDescription } from "@/lib/workspace/destructive-dialog";
import { baseThreadIds } from "@/mail-core/src/mail-list-model";
import { mailboxLabel } from "@/mail-core/src/mail-mailbox-tree";
import { threadUnread } from "@/mail-core/src/mail-thread-utils";
import { useMailFlagMutations } from "@/mail-core/src/use-mail-flag-mutations";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";
import { useMailThreadChange } from "@/mail-core/src/use-mail-thread-change";

/** Thread-level actions. Each applies at once, goes to the backend, and can be undone from its toast. */
export function useMailMutations({ shell, list }: { shell: MailShellState; list: MailListState }) {
  const { L, mailboxes, threads, show } = shell;
  const { selectedThreadIds: selectedIds, activeThreadId: activeId } = list;
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  const { applyChange, removeForever } = useMailThreadChange({ shell, list });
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
  const flags = useMailFlagMutations({ shell, applyChange, targetIds });
  const { setRead, starSelection } = flags;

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
    ...flags,
    selectionBarButtons,
    selectionBar,
    show,
  };
}

export type MailMutationsState = ReturnType<typeof useMailMutations>;
