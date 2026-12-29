import { Fragment, useMemo, useState } from "react";
import { Clock, Forward, Reply, ReplyAll } from "lucide-react";
import { Button } from "@/button/src/button";
import { formatListDateTime } from "@/lib/datetime/format-list-date";
import type { MailImageSenders, MailThread } from "@/lib/models/mail-types";
import { Tag, TagGroup } from "@/tag/src/tag";
import { isValidNewTag } from "@/lib/tags/tag-rules";
import { MailMessageCard, type MailMessageCardProps } from "@/mail-core/src/mail-message-card";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { isSnoozed } from "@/mail-core/src/mail-views";

export type MailThreadViewProps = {
  thread: MailThread;
  L: MailUILabels;
  myEmails: ReadonlySet<string>;
  now: Date;
  onReply: (messageId?: string) => void;
  onReplyAll: (messageId?: string) => void;
  onForward: (messageId?: string) => void;
  onEditDraft: () => void;
  /** Every tag in use, offered while adding. */
  availableTags?: readonly string[];
  /** With both set, the tags are editable in place, as in Notes and Drive. */
  onTagAdd?: (tag: string) => void;
  onTagRemove?: (tag: string) => void;
  onDownload?: (attachmentId: string) => void;
  imageSenders?: MailImageSenders;
  inlineImageUrl?: (attachmentId: string) => Promise<string>;
  attachmentMenu?: MailMessageCardProps["attachmentMenu"];
};

/** Messages that start open: the newest, anything unread, and drafts. */
function initiallyOpen(thread: MailThread): Set<string> {
  const open = new Set<string>();
  const last = thread.messages[thread.messages.length - 1];
  if (last) open.add(last.id);
  for (const message of thread.messages) if (message.unread || message.draft) open.add(message.id);
  return open;
}

/** An open conversation: subject, labels, the newest message and the answer buttons, then the earlier messages. Remount per thread (`key`). */
export function MailThreadView({
  thread,
  L,
  myEmails,
  now,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
  availableTags,
  onTagAdd,
  onTagRemove,
  onDownload,
  imageSenders,
  inlineImageUrl,
  attachmentMenu,
}: MailThreadViewProps) {
  const [open, setOpen] = useState(() => initiallyOpen(thread));
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const answerable = thread.messages.some((message) => !message.draft);
  // Newest first: the latest mail opens on top, the earlier ones fold below it.
  const newestFirst = useMemo(() => [...thread.messages].reverse(), [thread.messages]);
  const answerRow = answerable ? (
    <div className="mail-thread__answer">
      <Button
        type="button"
        variant="outline"
        label={L.reply}
        icon={<Reply />}
        onClick={() => onReply()}
      />
      <Button
        type="button"
        variant="outline"
        label={L.replyAll}
        icon={<ReplyAll />}
        onClick={() => onReplyAll()}
      />
      <Button
        type="button"
        variant="outline"
        label={L.forward}
        icon={<Forward />}
        onClick={() => onForward()}
      />
    </div>
  ) : null;

  return (
    <article className="mail-thread" aria-label={thread.subject || L.noSubject}>
      <header className="mail-thread__header">
        <h1 className="mail-thread__subject">{thread.subject || L.noSubject}</h1>
        <div className="mail-thread__tags">
          {thread.tags.length > 0 || (onTagAdd && onTagRemove) ? (
            <TagGroup
              size="lg"
              tags={thread.tags}
              readonly={!(onTagAdd && onTagRemove)}
              suggestions={availableTags ? [...availableTags] : undefined}
              acceptTag={isValidNewTag}
              rejectHint={L.newTagHint}
              onAddTag={onTagAdd}
              onRemoveTag={onTagRemove}
            />
          ) : null}
          {isSnoozed(thread, now) && thread.snoozedUntil ? (
            <Tag
              label={L.toastSnoozed(formatListDateTime(thread.snoozedUntil))}
              size="lg"
              icon={<Clock className="size-3.5" />}
            />
          ) : null}
        </div>
      </header>

      <div className="mail-thread__messages">
        {newestFirst.map((message, index) => (
          <Fragment key={message.id}>
            <MailMessageCard
              message={message}
              L={L}
              myEmails={myEmails}
              expanded={open.has(message.id)}
              onToggle={() => toggle(message.id)}
              onEditDraft={onEditDraft}
              onDownload={onDownload}
              imageSenders={imageSenders}
              inlineImageUrl={inlineImageUrl}
              attachmentMenu={attachmentMenu}
            />
            {/* The answer sits under the newest message; the history follows below it. */}
            {index === 0 ? answerRow : null}
          </Fragment>
        ))}
      </div>
    </article>
  );
}
