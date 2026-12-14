import { useMemo, useState, type ReactNode } from "react";
import { ExternalTag } from "@/tag/src/external-tag";
import {
  CircleAlert,
  Clock,
  MessageSquare,
  MessageSquareReply,
  Pencil,
  Smile,
  Trash2,
} from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { useTextEditor } from "@/text-editor-core/src/use-text-editor";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { type UserAvatarPresence } from "@/lib/models/user-presence";
import { ChatLinkPreview } from "@/chat-ui/src/chat-link-preview";
import { createChatLinkPreviewInline } from "@/chat-ui/src/chat-link-preview-inline";
import { createChatFileLinkInline } from "@/chat-ui/src/chat-file-link-inline";
import { chatPreviewLinkMarkdown } from "@/chat-ui/src/chat-link-preview-url";
import { useChatLinkPreviewSources } from "@/chat-ui/src/use-chat-link-preview-sources";
import { ChatInlineLinkTooltip } from "@/chat-ui/src/chat-inline-link-tooltip";
import { ChatMessageImages } from "@/chat-ui/src/chat-message-images";
import { ChatFileCard } from "@/chat-ui/src/chat-file-card";
import { ChatReactionBar } from "@/chat-ui/src/chat-reaction-bar";
import { ReactionPicker } from "@/reaction-picker/src/reaction-picker";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import {
  chatMessageCanOpenThread,
  omitChatNestedThreadActions,
} from "@/chat-ui/src/chat-thread-actions";
import { chatThreadReplyCountLabel } from "@/chat-ui/src/chat-thread-reply-count";
import {
  escapeMarkdownHtml,
  highlightChatMentionsMarkdown,
} from "@/chat-ui/src/chat-mention-utils";
import { formatChatTime, formatChatTimeShort } from "@/chat-ui/src/chat-message-group";
import type {
  ChatMessage as ChatMessageModel,
  ChatMessageSyncState,
} from "@/lib/models/chat-types";
import { cn } from "@/lib/utils";
import "@/text-editor-core/src/text-editor.css";
import "@/chat-ui/src/chat-ui.css";
import "@/chat-ui/src/chat-message.css";

export type ChatMessageActionId = "reply" | "react" | "edit" | "delete";

export type ChatMessageAction = {
  id: ChatMessageActionId;
  label?: string;
  onClick: () => void;
};

export type ChatMessageProps = {
  message: ChatMessageModel;
  currentUserId: string;
  continuation?: boolean;
  editing?: boolean;
  actions?: ChatMessageAction[];
  onToggleReaction?: (emoji: string) => void;
  /** Replaces the clock time in the header (thread comments: "2h ago"); the full date shows on hover. */
  formatTime?: (createdAt: number) => string;
  /** Inline HTML in the body shows as text instead of being parsed (thread comments). */
  htmlAsText?: boolean;
  /** Shows reactions without toggling them, when there is no `onToggleReaction`. */
  reactionsReadOnly?: boolean;
  /** Opens the thread from the replies chip under the body. */
  onOpenThread?: () => void;
  /** False inside ThreadPanel — one level only (main → thread). */
  allowThread?: boolean;
  presence?: UserAvatarPresence;
  /** In-place editor (typically `ChatComposer`) while `editing` is true. */
  editComposer?: ReactNode;
  /**
   * Outside-link previews (#2492): the inline icon + title link always shows; false
   * leaves out the cards under the message (comment threads keep it compact).
   */
  linkPreviewCards?: boolean;
  className?: string;
};

/** A message body as Chat, Meet and thread comments render it: markdown, links open, mentions highlighted. */
export function ChatMarkdownBody({
  content,
  mentions,
  previews,
  files,
  htmlAsText = false,
}: {
  content: string;
  mentions: ChatMessageModel["mentions"];
  previews: Readonly<ChatMessageModel["previews"]>;
  files: Readonly<NonNullable<ChatMessageModel["files"]>>;
  htmlAsText?: boolean;
}) {
  // The editor takes its extensions at mount; the caller remounts on new previews.
  const inline = useMemo(
    () => [createChatLinkPreviewInline(previews), createChatFileLinkInline(files)],
    [previews, files],
  );
  const editor = useTextEditor({
    content: chatPreviewLinkMarkdown(
      highlightChatMentionsMarkdown(htmlAsText ? escapeMarkdownHtml(content) : content, mentions),
      previews,
    ),
    format: "markdown",
    editable: false,
    extraExtensions: inline,
    // A URL in a message is a link, and a rendered link opens (new tab).
    links: { linkify: true, openOnClick: true },
  });
  return (
    <ChatInlineLinkTooltip>
      <TextEditorSheet editor={editor} variant="inline" slashMenu={false} />
    </ChatInlineLinkTooltip>
  );
}

const ACTION_ICONS: Record<ChatMessageActionId, typeof Pencil> = {
  reply: MessageSquareReply,
  react: Smile,
  edit: Pencil,
  delete: Trash2,
};

const ACTION_LABELS: Record<ChatMessageActionId, string> = {
  reply: chatUiLabels.reply,
  react: chatUiLabels.react,
  edit: chatUiLabels.edit,
  delete: chatUiLabels.delete,
};

export function ChatMessage({
  message,
  currentUserId,
  continuation = false,
  editing = false,
  actions,
  onToggleReaction,
  reactionsReadOnly = false,
  htmlAsText = false,
  formatTime,
  onOpenThread,
  allowThread = true,
  presence,
  editComposer,
  linkPreviewCards = true,
  className,
}: ChatMessageProps) {
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const deleted = Boolean(message.deletedAt);
  const attachments = deleted ? [] : (message.attachments ?? []);
  const files = deleted ? [] : (message.files ?? []);
  const previews = useChatLinkPreviewSources(message.previews);
  const showHeader = !continuation;
  const showReactions =
    !deleted && message.reactions.length > 0 && (Boolean(onToggleReaction) || reactionsReadOnly);
  const replyCount = message.replyCount ?? 0;
  const threadAllowed = allowThread && chatMessageCanOpenThread(message);
  const showReplies = !deleted && !editing && threadAllowed && replyCount > 0;
  const resolvedActions = threadAllowed ? actions : omitChatNestedThreadActions(actions);
  const openThread = threadAllowed
    ? (onOpenThread ?? resolvedActions?.find((action) => action.id === "reply")?.onClick)
    : undefined;
  const hoverActions =
    resolvedActions && resolvedActions.length > 0 && !deleted && !editing ? (
      <div className="chat-message__actions">
        {resolvedActions.map((action) => {
          const Icon = ACTION_ICONS[action.id];
          const label = action.label ?? ACTION_LABELS[action.id];
          if (action.id === "react" && onToggleReaction) {
            return (
              <ReactionPicker
                key={action.id}
                open={reactionPickerOpen}
                onOpenChange={setReactionPickerOpen}
                side="bottom"
                align="end"
                trigger={<IconButton label={label} icon={<Icon />} size="lg" variant="outline" />}
                isPicked={(emoji) =>
                  message.reactions?.some(
                    (reaction) =>
                      reaction.emoji === emoji && reaction.authors.includes(currentUserId),
                  ) ?? false
                }
                onPick={onToggleReaction}
              />
            );
          }
          return (
            <IconButton
              key={action.id}
              label={label}
              icon={<Icon />}
              size="lg"
              variant="outline"
              onClick={action.onClick}
            />
          );
        })}
      </div>
    ) : null;

  return (
    <article
      className={cn(
        "chat-ui chat-message",
        continuation && "chat-message--continuation",
        className,
      )}
      data-deleted={deleted ? "true" : "false"}
      data-editing={editing ? "true" : "false"}
    >
      {showHeader ? (
        <UserAvatar
          displayName={message.authorName}
          compact
          size="md"
          presence={presence}
          variant="tint"
          className="chat-message__avatar"
        />
      ) : (
        <div className="chat-message__avatar-spacer" aria-hidden />
      )}
      <div className="chat-message__main">
        {showHeader ? (
          <header className="chat-message__header">
            <span className="chat-message__author">{message.authorName}</span>
            <ExternalTag username={message.authorId} />
            <time
              className="chat-message__time"
              dateTime={new Date(message.createdAt).toISOString()}
              title={formatTime ? new Date(message.createdAt).toLocaleString() : undefined}
            >
              {formatTime ? formatTime(message.createdAt) : formatChatTime(message.createdAt)}
            </time>
            {message.editedAt ? (
              <span className="chat-message__edited">{chatUiLabels.edited}</span>
            ) : null}
          </header>
        ) : (
          <time className="chat-message__time" dateTime={new Date(message.createdAt).toISOString()}>
            {formatChatTimeShort(message.createdAt)}
          </time>
        )}
        {deleted ? (
          <p className="chat-message__deleted">{chatUiLabels.deleted}</p>
        ) : editing && editComposer ? (
          editComposer
        ) : (
          <>
            {attachments.length > 0 ? <ChatMessageImages attachments={attachments} /> : null}
            {message.body.trim() !== "" || attachments.length === 0 ? (
              <div className="chat-message__body">
                <ChatMarkdownBody
                  // The read-only editor takes its content at mount: a new body (an edit,
                  // here or from someone else) mounts a fresh one.
                  // New previews (or their icons, once read) remount it too: the inline
                  // links are drawn at mount.
                  key={`${message.body}\n${previews.map((preview) => `${preview.url} ${preview.iconSrc ?? ""}`).join(" ")}\n${files.map((file) => `${file.nodeId} ${file.state}`).join(" ")}`}
                  content={message.body}
                  mentions={message.mentions}
                  previews={previews}
                  files={files}
                  htmlAsText={htmlAsText}
                />
              </div>
            ) : null}
          </>
        )}
        {message.syncState && !editing ? <ChatMessageSync state={message.syncState} /> : null}
        {files.length > 0 && !editing ? (
          <div className="chat-message__previews">
            {files.map((file) => (
              <ChatFileCard key={file.nodeId} file={file} currentUserId={currentUserId} />
            ))}
          </div>
        ) : null}
        {linkPreviewCards && !deleted && !editing && previews.length > 0 ? (
          <div className="chat-message__previews">
            {previews.map((preview) => (
              <ChatLinkPreview key={preview.url} preview={preview} />
            ))}
          </div>
        ) : null}
        {showReactions || showReplies ? (
          <div className="chat-message__footer">
            {showReactions ? (
              <ChatReactionBar
                className="chat-message__reactions"
                reactions={message.reactions}
                currentUserId={currentUserId}
                onToggleReaction={onToggleReaction ?? (() => {})}
                readOnly={!onToggleReaction}
              />
            ) : null}
            {showReplies ? (
              <button
                type="button"
                className="reaction-chip chat-message__replies"
                disabled={!openThread}
                onClick={openThread}
              >
                <MessageSquare className="reaction-chip__add-icon" aria-hidden />
                <span className="reaction-chip__count">
                  {chatThreadReplyCountLabel(replyCount)}
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {hoverActions}
    </article>
  );
}

/** Under the body: the message has not reached the server yet. */
function ChatMessageSync({ state }: { state: ChatMessageSyncState }) {
  const Icon = state === "failed" ? CircleAlert : Clock;
  return (
    <p className="chat-message__sync" data-sync-state={state}>
      <Icon className="chat-message__sync-icon" aria-hidden />
      {state === "failed" ? chatUiLabels.notSent : chatUiLabels.sending}
    </p>
  );
}
