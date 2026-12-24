import { DocsCommentBody } from "@/docs-core/src/collab/docs-comments/docs-comment-body";
import { ExternalTag } from "@/tag/src/external-tag";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import type { DocsCommentMessage } from "@/text-editor-core/docs-collab/docs-comments-types";
import { formatRelativeTimestamp } from "@/text-editor-core/docs-collab/docs-comments/docs-comments-utils";
import "./docs-collab-message-reply.css";

export type DocsCollabMessageReplyProps = {
  message: DocsCommentMessage;
};

export function DocsCollabMessageReply({ message }: DocsCollabMessageReplyProps) {
  return (
    <div className="docs-collab-message-reply">
      <UserAvatar
        displayName={message.author.name}
        compact
        size="md"
        variant="tint"
        className="docs-collab-message-reply__avatar"
      />
      <div className="docs-collab-message-reply__content">
        <div className="docs-collab-message-reply__header">
          <span className="docs-collab-message-reply__author">{message.author.name}</span>
          <ExternalTag username={message.author.id} />
          <time className="docs-collab-message-reply__time" dateTime={message.createdAt}>
            {formatRelativeTimestamp(message.createdAt)}
          </time>
        </div>
        <div className="docs-collab-message-reply__body">
          <DocsCommentBody content={message.body} />
        </div>
      </div>
    </div>
  );
}

/** @deprecated Use DocsCollabMessageReply */
export type DocsCommentsReplyProps = DocsCollabMessageReplyProps;

/** @deprecated Use DocsCollabMessageReply */
export const DocsCommentsReply = DocsCollabMessageReply;
