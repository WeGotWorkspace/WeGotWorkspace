import { memo } from "react";
import { Archive, Paperclip, Star } from "lucide-react";
import { ListItem } from "@/list-item/src/list-item";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type { MailAccount, MailThread } from "@/lib/models/mail-types";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { useIsMobile } from "@/hooks/use-mobile";
import { mailAccountLabel } from "@/mail-core/src/mail-sidebar-accounts";
import { workspaceListRowPropsEqual } from "@/workspace-list/src/workspace-list-row-props";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import {
  addressLabel,
  threadCorrespondent,
  threadDate,
  threadHasAttachments,
  threadIsDraft,
  threadParticipantsLabel,
  threadPreview,
  threadUnread,
} from "@/mail-core/src/mail-thread-utils";

export type MailListRowProps = {
  thread: MailThread;
  L: MailUILabels;
  myEmails: ReadonlySet<string>;
  /** Set when the list mixes accounts: the row's foot names the one it belongs to. */
  account: MailAccount | null;
  isTouch: boolean;
  dragging: boolean;
  /** Must keep its identity across renders, or every row re-renders. */
  onToggleStar: (id: string) => void;
  /** Must keep its identity across renders, or every row re-renders. */
  onArchive: (id: string) => void;
};

/**
 * One conversation in the list: who it is with, the subject, a line of the newest
 * message, and marks for unread, files and stars. Memoized per thread.
 */
export const MailListRow = memo(function MailListRow({
  thread,
  L,
  myEmails,
  account,
  isTouch,
  dragging,
  onToggleStar,
  onArchive,
}: MailListRowProps) {
  const unread = threadUnread(thread);
  const draft = threadIsDraft(thread);
  const narrow = useIsMobile();
  const correspondent = threadCorrespondent(thread, myEmails);
  const people = draft
    ? thread.messages[0].to.map(addressLabel).join(", ")
    : threadParticipantsLabel(thread, myEmails, L.meLabel);
  const count = thread.messages.length;

  const icons = [
    unread ? (
      <span key="unread" className="mail-list__unread-dot" role="img" aria-label={L.unread} />
    ) : null,
    threadHasAttachments(thread) ? (
      <span key="attachment" className="mail-list__mark" role="img" aria-label={L.hasAttachment}>
        <Paperclip className="size-3.5" aria-hidden />
      </span>
    ) : null,
    thread.starred ? (
      <span
        key="star"
        className="mail-list__mark mail-list__mark--star"
        role="img"
        aria-label={L.star}
      >
        <Star className="size-3.5" fill="currentColor" aria-hidden />
      </span>
    ) : null,
  ].filter(Boolean);

  return (
    <ListItem
      id={thread.id}
      title={thread.subject?.trim() ? thread.subject : ""}
      emptyTitle={L.noSubject}
      subtitle={
        <span className="mail-list__people" data-unread={unread ? "true" : "false"}>
          {draft ? <span className="mail-list__draft">{L.draftPrefix}</span> : null}
          <span className="mail-list__people-names">{people}</span>
          {count > 1 ? <span className="mail-list__count">{count}</span> : null}
        </span>
      }
      metaPosition="above"
      date={formatListDateTime(threadDate(thread))}
      icons={icons}
      text={threadPreview(thread) || null}
      /* Suite list norm: where the item lives sits at its foot, as in Notes; named as the sidebar names it. */
      footer={
        account ? <span className="mail-list__mailbox">{mailAccountLabel(account, L)}</span> : null
      }
      // Sized so the row text starts on the line of the header title (after its sidebar toggle).
      leading={
        <UserAvatar displayName={addressLabel(correspondent)} compact size={narrow ? "xs" : "sm"} />
      }
      isActive={false}
      isSelected={false}
      selectionMode={false}
      isTouch={isTouch}
      isDragging={dragging}
      {...(isTouch
        ? {
            swipeLeftAction: {
              icon: <Star className="size-5" fill={thread.starred ? "currentColor" : "none"} />,
              label: thread.starred ? L.unstar : L.star,
              onActivate: () => onToggleStar(thread.id),
            },
            swipeRightAction: {
              icon: <Archive className="size-5" />,
              label: L.archive,
              destructive: true,
              onActivate: () => onArchive(thread.id),
            },
          }
        : {})}
    />
  );
}, workspaceListRowPropsEqual);
