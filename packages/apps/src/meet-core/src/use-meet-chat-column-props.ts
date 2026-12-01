import { useCallback, useMemo } from "react";
import type {
  ChatAuthorPresenceMap,
  ChatMentionPrincipal,
  ChatSendPayload,
} from "@/lib/models/chat-types";
import type { MeetCallStageRoomProps } from "@/meet-core/src/meet-call-stage";
import {
  meetCallStageShowsStage,
  type MeetCallStageLayout,
} from "@/meet-core/src/meet-call-stage-layout";
import { mergeMeetRoomChatIntoChannel } from "@/meet-core/src/meet-chat-line";
import { meetRoomChatBody } from "@/meet-core/src/meet-channel-chat-echo";
import type { MeetChatColumnProps } from "@/meet-core/src/meet-chat-column";
import type { ChatMessage, MeetChatOperations } from "@/lib/models/meet-types";
import type { ChatComposerImagesOptions } from "@/chat-ui/src/chat-composer";
import { useConnectivity } from "@/hooks/use-connectivity";
import { chatUiLabels } from "@/chat-ui/src/chat-labels";
import { renderMeetChatImagePicker } from "@/meet-core/src/meet-chat-image-picker";
import type { useMeetChatSession } from "@/meet-core/src/use-meet-chat-session";

export type MeetChatColumnWiring = {
  /** Everything the chat column needs except the caught-up callback, which differs per surface. */
  chatColumnProps: Omit<MeetChatColumnProps, "onCaughtUpChange">;
  sendThreadReply: (parentId: string, payload: ChatSendPayload) => void;
  onToggleThreadReaction: (messageId: string, emoji: string) => void;
  onSaveEdit: (messageId: string, payload: ChatSendPayload) => void;
  onCancelEdit: () => void;
};

/** Messages and actions for the Meet chat column and its thread, bound to the chat session. */
export function useMeetChatColumnProps({
  chat,
  selectedId,
  currentUserId,
  mentionPrincipals,
  authorPresence,
  placeholder,
  typingByChannel,
  onComposerTyping,
  callRoom,
  liveCallChannelId,
  stageLayout,
  onOpenThread,
  onExpandChatPanel,
  onSendThreadReply,
  uploadImage,
  requestLinkPreview,
  imageDrive,
  onNotice,
  onError,
}: {
  chat: ReturnType<typeof useMeetChatSession>;
  selectedId: string | null;
  currentUserId: string;
  mentionPrincipals: ChatMentionPrincipal[];
  authorPresence?: ChatAuthorPresenceMap;
  placeholder?: string;
  typingByChannel?: Record<string, string[]>;
  onComposerTyping?: (channelId: string, typing: boolean) => void;
  callRoom?: MeetCallStageRoomProps | null;
  liveCallChannelId?: string | null;
  stageLayout: MeetCallStageLayout;
  onOpenThread: (message: ChatMessage) => void;
  /** Expanded call: replying has to bring the chat rail back out. */
  onExpandChatPanel: () => void;
  onSendThreadReply?: (parentId: string, payload: ChatSendPayload) => void;
  /** Stores a chat image for a channel; absent: the composer takes text only. */
  uploadImage?: MeetChatOperations["uploadImage"];
  /** Previews for pasted outside links; absent: pasting a link shows no card. */
  requestLinkPreview?: MeetChatOperations["requestLinkPreview"];
  /** The viewer's Drive: the image button opens a picker for it instead of the file chooser. */
  imageDrive?: MeetChatOperations["imageDrive"];
  /** Short notices for the person (files that were not images). */
  onNotice?: (message: string) => void;
  onError: (error: unknown) => void;
}): MeetChatColumnWiring {
  const { online } = useConnectivity();
  const images = useMemo<ChatComposerImagesOptions | undefined>(() => {
    if (!uploadImage || !selectedId) return undefined;
    return {
      upload: (file, opts) => uploadImage(selectedId, file, opts),
      // Images go to the server straight away; offline there is nowhere to put them.
      disabledReason: online ? null : chatUiLabels.addImageOffline,
      onNotice,
      ...(imageDrive
        ? {
            renderPicker: renderMeetChatImagePicker({
              drive: imageDrive,
              currentUsername: currentUserId,
              onNotice,
            }),
          }
        : {}),
    };
  }, [currentUserId, imageDrive, onNotice, online, selectedId, uploadImage]);
  const sendThreadReply = useCallback(
    (parentId: string, payload: ChatSendPayload) => {
      if (onSendThreadReply) {
        onSendThreadReply(parentId, payload);
        return;
      }
      void chat.sendThreadReply(payload).catch(onError);
    },
    [chat.sendThreadReply, onError, onSendThreadReply],
  );
  const onToggleThreadReaction = useCallback(
    (messageId: string, emoji: string) => {
      void chat.react(messageId, emoji).catch(onError);
    },
    [chat.react, onError],
  );
  const onSendChannel = useCallback(
    (payload: ChatSendPayload) => {
      // The send hands back its echo id before the save settles, so the room
      // copy goes out beside the channel write instead of behind it.
      const send = chat.sendChannel(payload);
      void send.saved.catch(onError);
      if (callRoom?.controller.inCall) {
        void callRoom.controller.sendChat(
          meetRoomChatBody(payload.body, payload.attachments?.length ?? 0),
          send,
        );
      }
    },
    [callRoom, chat.sendChannel, onError],
  );
  const onReactChannel = useCallback(
    (messageId: string, emoji: string) => {
      void chat.react(messageId, emoji).catch(onError);
    },
    [chat.react, onError],
  );
  const onReplyChannel = useCallback(
    (message: ChatMessage) => {
      if (meetCallStageShowsStage(stageLayout)) onExpandChatPanel();
      onOpenThread(message);
    },
    [onExpandChatPanel, onOpenThread, stageLayout],
  );
  const onDeleteChannel = useCallback(
    (messageId: string) => {
      chat.deleteMessage(messageId);
    },
    [chat.deleteMessage],
  );
  const onCancelEdit = useCallback(() => {
    chat.setEditingMessageId(null);
  }, [chat.setEditingMessageId]);
  const onSaveEdit = useCallback(
    (messageId: string, payload: ChatSendPayload) => {
      void chat.editMessage(messageId, payload).catch(onError);
    },
    [chat.editMessage, onError],
  );
  const typingNames = useMemo(() => {
    if (!selectedId) return [];
    return (typingByChannel?.[selectedId] ?? [])
      .filter((userId) => userId !== currentUserId)
      .map(
        (userId) =>
          mentionPrincipals.find((principal) => principal.id === userId)?.displayName ?? userId,
      );
  }, [currentUserId, mentionPrincipals, selectedId, typingByChannel]);
  const onComposerTypingForSelected = useCallback(
    (typing: boolean) => {
      if (selectedId) onComposerTyping?.(selectedId, typing);
    },
    [onComposerTyping, selectedId],
  );
  const liveCallMessages = useMemo(
    () =>
      mergeMeetRoomChatIntoChannel(
        chat.channelMessages,
        callRoom?.controller.inCall ? callRoom.controller.chatMessages : [],
        selectedId ?? liveCallChannelId ?? "call",
      ),
    [
      callRoom?.controller.chatMessages,
      callRoom?.controller.inCall,
      chat.channelMessages,
      liveCallChannelId,
      selectedId,
    ],
  );
  return {
    chatColumnProps: {
      messages: liveCallMessages,
      currentUserId,
      principals: mentionPrincipals,
      authorPresence,
      placeholder,
      onSend: onSendChannel,
      onReact: onReactChannel,
      onReply: onReplyChannel,
      onDelete: onDeleteChannel,
      editingMessageId: chat.editingMessageId,
      onStartEdit: chat.setEditingMessageId,
      onCancelEdit,
      onSaveEdit,
      typingNames,
      onComposerTyping: onComposerTypingForSelected,
      images,
      requestLinkPreview,
    },
    sendThreadReply,
    onToggleThreadReaction,
    onSaveEdit,
    onCancelEdit,
  };
}
