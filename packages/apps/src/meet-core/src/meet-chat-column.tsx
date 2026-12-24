import { memo, type ReactNode } from "react";
import { ChatComposer, type ChatComposerImagesOptions } from "@/chat-ui/src/chat-composer";
import type { ChatComposerFilesOptions } from "@/chat-ui/src/use-chat-composer-files";
import { CHAT_COMPOSER_RICH } from "@/chat-ui/src/chat-composer-allow";
import { ReactionNamesProvider } from "@/reaction-picker/src/reaction-names";
import { ChatMessageList } from "@/chat-ui/src/chat-message-list";
import { useChatDock } from "@/chat-ui/src/use-chat-dock";
import type {
  ChatAuthorPresenceMap,
  ChatLinkPreviewRequest,
  ChatMentionPrincipal,
  ChatSendPayload,
} from "@/lib/models/chat-types";
import type { ChatMessage as MeetChatMessage } from "@/lib/models/meet-types";
import { chatMessageCanOpenThread } from "@/chat-ui/src/chat-thread-actions";
import { meetTypingLabel } from "@/meet-core/src/meet-typing-label";
import { cn } from "@/lib/utils";

export type MeetChatColumnProps = {
  messages: MeetChatMessage[];
  currentUserId: string;
  principals: readonly ChatMentionPrincipal[];
  placeholder?: string;
  onSend: (payload: ChatSendPayload) => void | Promise<unknown>;
  onReact: (messageId: string, emoji: string) => void;
  onReply: (message: MeetChatMessage) => void;
  onDelete: (messageId: string) => void;
  authorPresence?: ChatAuthorPresenceMap;
  editingMessageId?: string | null;
  onStartEdit?: (messageId: string) => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (messageId: string, payload: ChatSendPayload) => void;
  /** Display names currently typing in this conversation (ephemeral presence signal). */
  typingNames?: readonly string[];
  /** Composer activity for typing broadcasts: `true` = content present, `false` = stop. */
  onComposerTyping?: (typing: boolean) => void;
  onCaughtUpChange?: (caughtUp: boolean) => void;
  /** Images in the conversation composer; absent when this channel cannot take them. */
  images?: ChatComposerImagesOptions;
  /** Drive files in the composer; absent when this channel cannot take them. */
  files?: ChatComposerFilesOptions;
  /** Previews for pasted outside links (#2492); absent: no card on paste. */
  requestLinkPreview?: ChatLinkPreviewRequest;
  /** The open thread, shown under its message instead of in the side panel. */
  inlineThread?: { messageId: string; node: ReactNode } | null;
  className?: string;
};

export const MeetChatColumn = memo(function MeetChatColumn({
  messages,
  currentUserId,
  principals,
  placeholder,
  onSend,
  onReact,
  onReply,
  onDelete,
  authorPresence,
  editingMessageId = null,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  typingNames = [],
  onComposerTyping,
  onCaughtUpChange,
  images,
  files,
  requestLinkPreview,
  inlineThread,
  className,
}: MeetChatColumnProps) {
  const typingLabel = meetTypingLabel(typingNames);
  const { hostRef, dockRef } = useChatDock<HTMLDivElement, HTMLDivElement>();
  return (
    <div ref={hostRef} className={cn("meet-workspace__chat-column", className)}>
      <ReactionNamesProvider people={principals} selfId={currentUserId}>
        <ChatMessageList
          messages={messages}
          currentUserId={currentUserId}
          onToggleReaction={onReact}
          onCaughtUpChange={onCaughtUpChange}
          onOpenThread={(message) => {
            if (!chatMessageCanOpenThread(message)) return;
            const meetMessage = messages.find((row) => row.id === message.id);
            if (meetMessage) onReply(meetMessage);
          }}
          authorPresence={authorPresence}
          inlineThread={inlineThread}
          editingMessageId={editingMessageId}
          editComposer={(message) => (
            <ChatComposer
              allow={CHAT_COMPOSER_RICH}
              key={message.id}
              principals={principals}
              initialContent={message.body}
              onSend={(payload) => onSaveEdit?.(message.id, payload)}
              onCancel={onCancelEdit}
            />
          )}
          actionsForMessage={(message) => {
            const canWrite = message.authorId === currentUserId;
            const canOpenThread = chatMessageCanOpenThread(message);
            return [
              ...(canOpenThread
                ? [
                    {
                      id: "reply" as const,
                      onClick: () => {
                        const meetMessage = messages.find((row) => row.id === message.id);
                        if (meetMessage) onReply(meetMessage);
                      },
                    },
                  ]
                : []),
              { id: "react", onClick: () => undefined },
              ...(canWrite && onStartEdit
                ? [{ id: "edit" as const, onClick: () => onStartEdit(message.id) }]
                : []),
              ...(canWrite ? [{ id: "delete" as const, onClick: () => onDelete(message.id) }] : []),
            ];
          }}
        />
      </ReactionNamesProvider>
      {/* Floats over the messages: the typing line, then the frosted composer. */}
      <div ref={dockRef} className="meet-workspace__chat-dock">
        <div className="meet-workspace__typing" aria-live="polite">
          {typingLabel ? <span className="meet-workspace__typing-pill">{typingLabel}</span> : null}
        </div>
        <div className="meet-workspace__chat-composer">
          <ChatComposer
            allow={CHAT_COMPOSER_RICH}
            principals={principals}
            placeholder={placeholder}
            onSend={onSend}
            onTypingChange={onComposerTyping}
            images={images}
            files={files}
            requestLinkPreview={requestLinkPreview}
          />
        </div>
      </div>
    </div>
  );
});
