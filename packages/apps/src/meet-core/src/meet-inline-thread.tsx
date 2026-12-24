import { memo } from "react";
import { ChatComposer } from "@/chat-ui/src/chat-composer";
import { CHAT_COMPOSER_RICH } from "@/chat-ui/src/chat-composer-allow";
import { ChatMessage } from "@/chat-ui/src/chat-message";
import { chatThreadReplyCountLabel } from "@/chat-ui/src/chat-thread-reply-count";
import type {
  ChatAuthorPresenceMap,
  ChatMentionPrincipal,
  ChatSendPayload,
} from "@/lib/models/chat-types";
import type { ChatMessage as MeetChatMessage } from "@/lib/models/meet-types";
import { meetLabels } from "@/meet-core/src/meet-labels";
import "@/meet-core/src/meet-workspace.css";

/** A thread under its message in the main chat: the replies, then a reply composer. */
export const MeetInlineThread = memo(function MeetInlineThread({
  parentId,
  replies,
  currentUserId,
  mentionPrincipals,
  authorPresence,
  onSendReply,
  onToggleReaction,
}: {
  parentId: string;
  replies: MeetChatMessage[];
  currentUserId: string;
  mentionPrincipals: readonly ChatMentionPrincipal[];
  authorPresence?: ChatAuthorPresenceMap;
  onSendReply?: (parentId: string, payload: ChatSendPayload) => void;
  onToggleReaction?: (messageId: string, emoji: string) => void;
}) {
  return (
    <section className="meet-inline-thread" aria-label={meetLabels.threadTitle}>
      <p className="meet-inline-thread__count">{chatThreadReplyCountLabel(replies.length)}</p>
      {replies.map((reply) => (
        <ChatMessage
          key={reply.id}
          message={reply}
          currentUserId={currentUserId}
          allowThread={false}
          presence={authorPresence?.[reply.authorId]}
          onToggleReaction={
            onToggleReaction ? (emoji) => onToggleReaction(reply.id, emoji) : undefined
          }
        />
      ))}
      {onSendReply ? (
        <div className="meet-inline-thread__composer">
          <ChatComposer
            allow={CHAT_COMPOSER_RICH}
            principals={mentionPrincipals}
            placeholder="Reply…"
            onSend={(payload) => onSendReply(parentId, payload)}
          />
        </div>
      ) : null}
    </section>
  );
});
