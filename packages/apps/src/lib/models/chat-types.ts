import type { UserAvatarPresence } from "@/lib/models/user-presence";

export type ChatAuthorPresence = UserAvatarPresence;

export type ChatAuthorPresenceMap = Readonly<Partial<Record<string, ChatAuthorPresence>>>;

export type ChatReaction = {
  emoji: string;
  authors: string[];
};

export type ChatMention = {
  id: string;
  displayName: string;
};

export type ChatMentionPrincipal = {
  id: string;
  displayName: string;
};

export type ChatLinkPreviewKind = "internal-file" | "internal-docs" | "external";

export type ChatLinkPreview = {
  url: string;
  kind: ChatLinkPreviewKind;
  title?: string;
  description?: string;
  siteName?: string;
  fileId?: string;
  docsId?: string;
  /** Optional fixture body for compact Docs previews (no network). */
  content?: string;
};

/** An image stored with the conversation; the message body is its caption. */
export type ChatAttachment = {
  /** FileNode id (`fn-…`) the image is read by. */
  nodeId: string;
  name: string;
  type: string;
  size: number;
};

/** Stores one image for a channel and answers with what a message attaches. */
export type ChatImageUploader = (
  file: File,
  opts?: { signal?: AbortSignal },
) => Promise<ChatAttachment>;

/** Reads an image's bytes by node id (authenticated). */
export type ChatImageLoader = (nodeId: string, signal?: AbortSignal) => Promise<Blob>;

export type ChatMessage = {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: number;
  editedAt?: number | null;
  deletedAt?: number | null;
  reactions: ChatReaction[];
  mentions: ChatMention[];
  previews: ChatLinkPreview[];
  /** Images on the message; absent or empty when it has none. */
  attachments?: ChatAttachment[];
  channelId?: string;
  threadId?: string | null;
  replyCount?: number;
  parentId?: string | null;
  /**
   * A send, edit or delete of this message the server has not taken yet:
   * `pending` while it waits, `failed` once sending it failed. Absent when the
   * server has it.
   */
  syncState?: ChatMessageSyncState;
};

export type ChatMessageSyncState = "pending" | "failed";

export type ChatUnfurlMap = Record<string, ChatLinkPreview>;

export type ChatSendPayload = {
  body: string;
  mentions: ChatMention[];
  /** Uploaded images; the body is their caption and may then be empty. */
  attachments?: ChatAttachment[];
};
