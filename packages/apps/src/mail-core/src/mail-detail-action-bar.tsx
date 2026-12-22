import { useState } from "react";
import {
  Archive,
  FolderInput,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  OctagonAlert,
  Reply,
  ReplyAll,
  Star,
  Trash2,
} from "lucide-react";
import { ActionBar, type ActionBarAction } from "@/action-bar/src/action-bar";
import type { MailMailboxRole, MailThread } from "@/lib/models/mail-types";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { MailPickTimeDialog } from "@/mail-core/src/mail-pick-time-dialog";
import { MailSnoozeMenu } from "@/mail-core/src/mail-thread-menus";
import { threadUnread } from "@/mail-core/src/mail-thread-utils";
import { isSnoozed } from "@/mail-core/src/mail-views";

export type MailDetailActionBarProps = {
  thread: MailThread;
  /** Where the conversation sits, so the bar offers the right moves. */
  role: MailMailboxRole | undefined;
  L: MailUILabels;
  now: Date;
  /** The list title on the mobile back control. */
  backLabel?: string;
  onBack: () => void;
  onReply: () => void;
  onReplyAll: () => void;
  onForward: () => void;
  onArchive: () => void;
  onMoveToInbox: () => void;
  onMoveTo: () => void;
  onDelete: () => void;
  onToggleStar: () => void;
  onToggleRead: () => void;
  onSpam: () => void;
  onNotSpam: () => void;
  onSnooze: (until: Date | null) => void;
};

/** Actions on the open conversation: answer on the left; file, flag and snooze on the right. */
export function MailDetailActionBar({
  thread,
  role,
  L,
  now,
  backLabel,
  onBack,
  onReply,
  onReplyAll,
  onForward,
  onArchive,
  onMoveToInbox,
  onMoveTo,
  onDelete,
  onToggleStar,
  onToggleRead,
  onSpam,
  onNotSpam,
  onSnooze,
}: MailDetailActionBarProps) {
  const [picking, setPicking] = useState(false);
  const inArchiveLike = role === "archive" || role === "trash" || role === "spam";
  const answerable = role !== "drafts";

  const leftActions: ActionBarAction[] = answerable
    ? [
        {
          id: "reply",
          label: L.reply,
          icon: <Reply />,
          onClick: onReply,
          showLabel: true,
          iconOnlyOnNarrow: true,
        },
        {
          id: "reply-all",
          label: L.replyAll,
          icon: <ReplyAll />,
          onClick: onReplyAll,
          collapseOnNarrow: true,
        },
        {
          id: "forward",
          label: L.forward,
          icon: <Forward />,
          onClick: onForward,
          collapseOnNarrow: true,
        },
      ]
    : [];

  const rightActions: ActionBarAction[] = [
    inArchiveLike
      ? { id: "inbox", label: L.moveToInbox, icon: <Inbox />, onClick: onMoveToInbox }
      : { id: "archive", label: L.archive, icon: <Archive />, onClick: onArchive },
    {
      id: "delete",
      label: role === "trash" ? L.deleteForever : L.delete,
      icon: <Trash2 />,
      onClick: onDelete,
      severity: "danger",
    },
    { id: "move", label: L.moveToEllipsis, icon: <FolderInput />, onClick: onMoveTo },
    {
      id: "star",
      label: thread.starred ? L.unstar : L.star,
      icon: <Star />,
      onClick: onToggleStar,
      active: thread.starred,
    },
    {
      id: "read",
      label: threadUnread(thread) ? L.markRead : L.markUnread,
      icon: threadUnread(thread) ? <MailOpen /> : <Mail />,
      onClick: onToggleRead,
    },
    role === "spam"
      ? { id: "not-spam", label: L.notSpam, icon: <Inbox />, onClick: onNotSpam }
      : { id: "spam", label: L.markSpam, icon: <OctagonAlert />, onClick: onSpam },
  ];

  return (
    <>
      <ActionBar
        onBack={onBack}
        backLabel={backLabel}
        leftActions={leftActions}
        rightActions={rightActions}
        rightMenuLabel={L.moreActions}
        rightLeading={
          <>
            <MailSnoozeMenu
              L={L}
              now={now}
              snoozed={isSnoozed(thread, now)}
              onSnooze={onSnooze}
              onPickTime={() => setPicking(true)}
            />
          </>
        }
      />
      <MailPickTimeDialog
        open={picking}
        title={L.snoozeUntil}
        confirmLabel={L.snooze}
        cancelLabel={L.dialogCancel}
        defaultValue={new Date(now.getTime() + 24 * 60 * 60 * 1000)}
        onConfirm={(date) => onSnooze(date)}
        onClose={() => setPicking(false)}
      />
    </>
  );
}
