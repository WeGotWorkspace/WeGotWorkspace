import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { TeamOwnerOption } from "@/lib/sharing/team-owner-options";
import type {
  ChatAttachment,
  ChatAuthorPresenceMap,
  ChatFileAccessResult,
  ChatFileRef,
  ChatMessageSyncState,
  ChatSendFile,
} from "@/lib/models/chat-types";
import type { HttpSignalingFetch } from "@/lib/rtc/signaling/http-client";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type { CollectionSharePrincipal, CollectionShareWith } from "@/lib/sharing/collection-share";
import type {
  WgwMeetChatRequest,
  WgwMeetChatResponse,
  WgwMeetJoinRequest,
  WgwMeetJoinResponse,
  WgwMeetLeaveRequest,
  WgwMeetLeaveResponse,
  WgwMeetPollRequest,
  WgwMeetPollResponse,
  WgwMeetPatchRoomRequest,
  WgwMeetReserveRoomRequest,
  WgwMeetRoomStatusRequest,
  WgwMeetRoomStatusResponse,
  WgwMeetSendRequest,
  WgwMeetSendResponse,
} from "@/lib/api/wgw/types";
import type { RtcSettingsSource } from "@/lib/api/wgw/rtc";
import type { RtcSettings } from "@/lib/rtc/types";

export type MeetRtcSettings = RtcSettings & { source?: RtcSettingsSource };

export type MeetChannelKind = "channel" | "meeting";

export type MeetChannelRights = {
  mayWriteAll?: boolean;
  mayShare?: boolean;
  mayReadItems?: boolean;
  mayDelete?: boolean;
  /** False for a Project channel: its name follows the Project. */
  mayRename?: boolean;
};

export type MeetChannel = {
  id: string;
  name: string;
  color?: string | null;
  kind: MeetChannelKind;
  scope: "personal" | "group";
  groupSlug?: string | null;
  /** The Project this channel belongs to (#818), or null. Mocks may leave it out. */
  projectId?: string | null;
  shareWith?: CollectionShareWith | null;
  isSharee?: boolean;
  /** A Team's own channel: named after the Team, so never renamed or edited. */
  isDefault?: boolean;
  myRights?: MeetChannelRights | null;
  /** Meeting kind: guest access is on by default. */
  guestAccess?: boolean;
  guestRoomCode?: string | null;
  /** Optional channel topic shown in the main header subtitle. */
  topic?: string | null;
  /** Story/fixture unread count — not a live product signal. */
  unreadCount?: number;
  /** Story/fixture: this channel already has a live call (peers in room). */
  callActive?: boolean;
  /** Optional roster size for header chrome; falls back to shareWith + owner. */
  memberCount?: number;
  /**
   * Server roster: usernames who may read the channel (owner side plus
   * sharees, groups expanded). The presence mesh sends previews only to them.
   */
  members?: string[];
};

export type ChatReaction = {
  emoji: string;
  authors: string[];
};

export type ChatMention = {
  id: string;
  displayName: string;
};

// One preview shape for every chat surface (chat-ui owns it).
export type { ChatLinkPreview, ChatLinkPreviewKind } from "@/lib/models/chat-types";
import type { ChatLinkPreview, ChatLinkPreviewRequest } from "@/lib/models/chat-types";

export type ChatMessage = {
  id: string;
  channelId: string;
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
  /** Drive files on the message; absent or empty when it has none. */
  files?: ChatFileRef[];
  threadId?: string | null;
  replyCount?: number;
  parentId?: string | null;
  /**
   * A queued send, edit or delete of this message the server has not taken
   * yet: `pending` while it waits, `failed` once sending it failed (it stays
   * queued until it is sent or dropped). Absent when the server has it.
   * Derived from the outbox when the cache is read; never stored.
   */
  syncState?: ChatMessageSyncState;
  /**
   * The message's `send` is still queued: the server has never seen it. Derived
   * from the outbox like `syncState`; never stored.
   */
  sendQueued?: boolean;
};

export type { ChatAttachment, ChatMessageSyncState };

export type MeetDirectoryGroup = TeamOwnerOption;

export type MeetUnfurlMap = Record<string, ChatLinkPreview>;

export type MeetChatState = {
  channels: MeetChannel[];
  messages: ChatMessage[];
};

export type MeetChannelWriteInput = {
  name: string;
  kind: MeetChannelKind;
  color?: string | null;
  groupSlug?: string | null;
  /** Meeting kind: keep the reserved ad-hoc room code shown at create. */
  guestRoomCode?: string | null;
};

export type MeetChannelPatchInput = {
  name?: string;
  color?: string | null;
  groupSlug?: string | null;
  shareWith?: CollectionShareWith | null;
};

export type MeetChatOperations = {
  sendMessage?: (
    channelId: string,
    body: string,
    opts?: {
      parentId?: string | null;
      messageId?: string;
      mentions?: ChatMention[];
      attachments?: ChatAttachment[];
      /** Drive files, with the access the sender chose. Needs the network; never queued. */
      files?: ChatSendFile[];
      /** Outside-link previews the sender kept; their ids go up as `previewIds` (#2492). */
      previews?: ChatLinkPreview[];
    },
  ) => Promise<ChatMessage>;
  /**
   * Asks the server for a preview of a pasted outside link (#2492). Absent (mock
   * tier, guests): pasting a link shows no card.
   */
  requestLinkPreview?: ChatLinkPreviewRequest;
  /**
   * Asks what attaching Drive files to this channel needs (#1625). Absent (guests): the
   * composer has no Attach file button.
   */
  checkFileAccess?: (
    channelId: string,
    nodeIds: string[],
    signal?: AbortSignal,
  ) => Promise<ChatFileAccessResult>;
  /**
   * Stores one image for a message in this channel (needs the network). The
   * message then attaches the answer with `sendMessage`.
   */
  uploadImage?: (
    channelId: string,
    file: File,
    opts?: { signal?: AbortSignal },
  ) => Promise<ChatAttachment>;
  /**
   * The viewer's Drive, for picking an image already there (the chat image dialog).
   * Absent (mock tier, guests): the composer opens the computer's file chooser.
   */
  imageDrive?: DriveAPIOperations;

  /**
   * Mints the client ULID the next `sendMessage` will save under. The room
   * echo needs that id before the save starts, so it cannot be minted inside.
   */
  newMessageId?: () => string;
  editMessage?: (messageId: string, body: string) => Promise<ChatMessage>;
  /** `signal` aborts the request when Undo is used while it is in flight. */
  deleteMessage?: (messageId: string, opts?: { signal?: AbortSignal }) => Promise<void>;
  react?: (messageId: string, emoji: string) => Promise<ChatMessage>;
  reply?: (
    parentId: string,
    body: string,
    opts?: { mentions?: ChatMention[] },
  ) => Promise<ChatMessage>;
  createChannel?: (input: MeetChannelWriteInput) => Promise<MeetChannel>;
  patchChannel?: (channelId: string, patch: MeetChannelPatchInput) => Promise<MeetChannel>;
  deleteChannel?: (channelId: string) => Promise<void>;
  patchChannelShareWith?: (
    channelId: string,
    shareWith: CollectionShareWith,
  ) => Promise<MeetChannel>;
  /** Find-or-create the DM channel with a workspace principal (chunk G); returns the real dm- channel. */
  openDm?: (principalId: string) => Promise<MeetChannel>;
  /** Advance the server read marker and zero local unread for this UI channel id. */
  markChannelRead?: (channelId: string) => Promise<void>;
  /**
   * Mark these inbox rows read with the channel's next read-marker post
   * instead of separate acks (#2986). Resolves true when the server took
   * them; false means the caller acks them itself.
   */
  clearChannelNotifications?: (channelId: string, notificationIds: string[]) => Promise<boolean>;
  startCall?: (channelId: string, options?: { video?: boolean }) => Promise<void>;
  leaveCall?: (channelId: string) => Promise<void>;
  searchSharePrincipals?: (query: string) => Promise<CollectionSharePrincipal[]>;
};

export type MeetUIData = {
  defaultDisplayName: string;
  rtc: MeetRtcSettings;
  channels?: MeetChannel[];
  messages?: ChatMessage[];
  directory?: CollectionSharePrincipal[];
  groups?: MeetDirectoryGroup[];
  unfurl?: MeetUnfurlMap;
  /** Fixture/demo presence for chat authors. */
  authorPresence?: ChatAuthorPresenceMap;
  /** DM unread counts keyed by directory user id (live: server read markers; stories: fixtures). */
  dmUnread?: Record<string, number>;
};

export type MeetAppBootstrap = {
  session: WorkspaceSession;
  data: MeetUIData;
};

export type MeetRequestOptions = {
  signal?: AbortSignal;
};

export type MeetAPIOperations = {
  roomStatus: (
    input: WgwMeetRoomStatusRequest,
    opts?: MeetRequestOptions,
  ) => Promise<WgwMeetRoomStatusResponse>;
  reserveRoom?: (
    input: WgwMeetReserveRoomRequest,
    opts?: MeetRequestOptions,
  ) => Promise<WgwMeetRoomStatusResponse>;
  patchRoomExpiresAt?: (
    input: WgwMeetPatchRoomRequest,
    opts?: MeetRequestOptions,
  ) => Promise<WgwMeetRoomStatusResponse>;
  join: (input: WgwMeetJoinRequest, opts?: MeetRequestOptions) => Promise<WgwMeetJoinResponse>;
  poll: (input: WgwMeetPollRequest, opts?: MeetRequestOptions) => Promise<WgwMeetPollResponse>;
  send: (input: WgwMeetSendRequest, opts?: MeetRequestOptions) => Promise<WgwMeetSendResponse>;
  leave: (input: WgwMeetLeaveRequest, opts?: MeetRequestOptions) => Promise<WgwMeetLeaveResponse>;
  chat: (input: WgwMeetChatRequest, opts?: MeetRequestOptions) => Promise<WgwMeetChatResponse>;
  /** Guest RTC signaling when the session has no auth token (wired in meet-api-source). */
  guestSignalingFetch?: () => HttpSignalingFetch;
  /**
   * Room ICE configuration for a session that could not read it at bootstrap.
   * Guest ops only: a signed-in bootstrap already carries the bearer.
   */
  rtcSettings?: (input: { room: string; sessionKey: string }) => Promise<MeetRtcSettings>;
};
