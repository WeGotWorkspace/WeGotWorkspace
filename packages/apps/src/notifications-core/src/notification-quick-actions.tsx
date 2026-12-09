import { useState, type ReactElement } from "react";
import { Check } from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import type { CalendarParticipationStatus } from "@/lib/models/calendar-attendees";
import type { CalendarSchedulingRespondStatus } from "@/lib/api/wgw/calendar-scheduling";
import "@/notifications-core/src/notification-quick-actions.css";

/** What a notification can be answered with, without opening its app. */
export type QuickRespond = {
  /** An agenda invite: the attendee's current answer and the call that sets it. */
  rsvp?: {
    status: CalendarParticipationStatus;
    respond: (status: CalendarSchedulingRespondStatus) => void;
  };
  /** A mention, comment or chat message: Reply opens its thread, the check marks it read. */
  replyable?: boolean;
};

const ANSWER_LABELS: Partial<Record<CalendarParticipationStatus, string>> = {
  accepted: "Going",
  tentative: "Maybe",
  declined: "Declined",
};

type NotificationQuickActionsProps = {
  quick: QuickRespond;
  /** The row is already read: a reaction row with no reaction of yours then has nothing to add. */
  read?: boolean;
  /** The check at the end of a reaction row: mark this one read. */
  onMarkRead?: () => void;
  /** Opens the item where its thread lives. */
  onReply?: () => void;
};

/**
 * The action line under a notification: Going / Maybe / Decline on an invite (then
 * "✓ Going  Change"), or Reply and a read check on a mention, comment or chat message.
 */
export function NotificationQuickActions({
  quick,
  read,
  onMarkRead,
  onReply,
}: NotificationQuickActionsProps): ReactElement | null {
  if (quick.rsvp) return <RsvpLine status={quick.rsvp.status} respond={quick.rsvp.respond} />;
  if (quick.replyable) return <ReplyLine read={read} onMarkRead={onMarkRead} onReply={onReply} />;
  return null;
}

function RsvpLine({
  status,
  respond,
}: {
  status: CalendarParticipationStatus;
  respond: (status: CalendarSchedulingRespondStatus) => void;
}): ReactElement {
  const [changing, setChanging] = useState(false);
  const answer = ANSWER_LABELS[status];
  if (answer && !changing) {
    return (
      <span className="notification-quick" data-line="rsvp">
        <span className="notification-quick__answer" data-answer={status}>
          <Check className="size-3.5" aria-hidden /> {answer}
        </span>
        <button
          type="button"
          className="notification-quick__change"
          onClick={() => setChanging(true)}
        >
          Change
        </button>
      </span>
    );
  }
  const send = (next: CalendarSchedulingRespondStatus) => {
    setChanging(false);
    respond(next);
  };
  return (
    <span className="notification-quick" data-line="rsvp">
      <Button variant="stroke" size="sm" label="Going" onClick={() => send("accepted")} />
      <Button variant="stroke" size="sm" label="Maybe" onClick={() => send("tentative")} />
      <Button variant="stroke" size="sm" label="Decline" onClick={() => send("declined")} />
    </span>
  );
}

function ReplyLine({
  read,
  onMarkRead,
  onReply,
}: Pick<NotificationQuickActionsProps, "read" | "onMarkRead" | "onReply">): ReactElement | null {
  if (read) return null;
  return (
    <span className="notification-quick" data-line="reply">
      {onReply ? <Button variant="stroke" size="md" label="Reply" onClick={onReply} /> : null}
      {onMarkRead ? (
        <IconButton
          className="notification-quick__read"
          label="Mark as read"
          icon={<Check className="size-4" aria-hidden />}
          size="md"
          variant="ghost"
          onClick={onMarkRead}
        />
      ) : null}
    </span>
  );
}
