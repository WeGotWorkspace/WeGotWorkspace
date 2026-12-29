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

/**
 * An image the server downloaded and serves from our own origin (never the outside site).
 * Live previews carry the server `id` (read with auth); stories and resolved previews carry `src`.
 */
export type ChatLinkPreviewImage = { id?: string; src?: string; width: number; height: number };

export type ChatLinkPreview = {
  url: string;
  kind: ChatLinkPreviewKind;
  /** Server-issued preview id (external previews), sent back as `previewIds`. */
  id?: string;
  title?: string;
  description?: string;
  siteName?: string;
  /** External only: the page image, from our own origin. */
  image?: ChatLinkPreviewImage;
  /** External only: the server id of the site icon, read like `image.id`. */
  iconId?: string;
  /** External only: the site icon, from our own origin. */
  iconSrc?: string;
  fileId?: string;
  docsId?: string;
  /** Optional fixture body for compact Docs previews (no network). */
  content?: string;
};

/** An image stored with the conversation; the message body is its caption. */
export type ChatAttachment = {
  /** FileNode id (`fn-…`) the image is read by; empty until the message create stored it. */
  nodeId: string;
  /** The sender's upload, before the message create stored it in the channel. */
  blobId?: string;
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

/** A Drive file referenced by a message. `unavailable` carries no details: gone and no access look the same. */
export type ChatFileRef =
  | { nodeId: string; state: "open"; name: string; size: number; type?: string; href?: string }
  | { nodeId: string; state: "unavailable" };

/** One grant the server applies together with the message (`files[].grants`). */
export type ChatFileGrant = {
  username?: string;
  groupSlug?: string;
  access: "view" | "edit";
};

/** One Drive file on a message being sent: the reference, plus the access the sender chose. */
export type ChatSendFile = {
  nodeId: string;
  name: string;
  size: number;
  type?: string;
  grants?: ChatFileGrant[];
};

/** One node of the access check (`POST /chat/channels/{id}/file-access`). */
export type ChatFileAccessNode = {
  nodeId: string;
  name: string;
  type: string;
  size: number;
  canGrant: boolean;
  everyoneCanOpen: boolean;
  /** Team channels only: the Team, and whether it still lacks access. */
  team?: { groupSlug: string; name: string; missing: boolean };
  /** DMs and personal channels only; omitted when the sender cannot grant. */
  missing?: { username: string; displayName: string }[];
};

export type ChatFileAccessResult = {
  nodes: ChatFileAccessNode[];
  notFound: string[];
};

/** Asks what sending these files would need: who can open them and what the sender may grant. */
export type ChatFileAccessCheck = (
  nodeIds: string[],
  signal?: AbortSignal,
) => Promise<ChatFileAccessResult>;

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
  /** Drive files the message points at; absent or empty when it has none. */
  files?: ChatFileRef[];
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
  /** Outside-link previews the sender kept (server-issued, sent back as `previewIds`). */
  previews?: ChatLinkPreview[];
  /** Drive files (at most 10 with the images); the body may then be empty. */
  files?: ChatSendFile[];
};

/** Asks the server for an outside-link preview; null when there is none to show. */
export type ChatLinkPreviewRequest = (
  url: string,
  signal: AbortSignal,
) => Promise<ChatLinkPreview | null>;

/** Reads a stored link-preview image or icon by its server id (authenticated). */
export type ChatLinkPreviewImageLoader = (id: string, signal?: AbortSignal) => Promise<Blob>;
