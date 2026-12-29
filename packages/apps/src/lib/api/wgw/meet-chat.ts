import { apiErrorText } from "@/lib/api/wgw/error-text";
import { TRAFFIC_CLASS_HEADER } from "@/lib/traffic/request-governor";
import type {
  ChatAttachment as WgwChatAttachment,
  ChatChannel as WgwChatChannel,
  ChatChannelChangesResponse,
  ChatChannelCreate,
  ChatChannelListResponse,
  ChatChannelPatch,
  ChatFileAccessResponse,
  ChatFileRef as WgwChatFileRef,
  ChatFileRefCreate as WgwChatFileCreate,
  ChatMessage as WgwChatMessage,
  ChatMessageChangesResponse,
  ChatMessageCreate,
  ChatMessageListResponse,
  ChatMessagePatch,
} from "@wgw/openapi-types/chat-types";
import {
  chatSetCreate,
  chatSetDestroy,
  chatSetUpdate,
  MeetChatRequestError,
} from "@/lib/api/wgw/meet-chat-jmap";
import { rememberPendingChatImage } from "@/lib/chat/pending-chat-images";
import { driveJmapSession, uploadJmapBlob } from "@/lib/api/wgw/drive-jmap";
import type { ChatFileAccessResult, ChatFileRef, ChatSendFile } from "@/lib/models/chat-types";
import type {
  ChatAttachment,
  ChatMessage,
  MeetChannel,
  MeetChannelKind,
  MeetChannelRights,
} from "@/lib/models/meet-types";
import type { CollectionShareWith } from "@/lib/sharing/collection-share";
import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { chatLinkPreviewFromWire } from "@/lib/api/wgw/link-previews";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import {
  cachedChatChannelWakeTargets,
  cachedChatMessageChannelId,
  chatChannelWakeTargets,
  wakeAfterChatWrite,
} from "@/lib/offline/meet-chat/meet-chat-wake";
import { dataUrlToBlob } from "./meet-chat-data-url";

export type { WgwChatChannel, WgwChatMessage };

export { MeetChatRequestError };

/**
 * An image on a message create: an upload of the sender's own (`blobId`), stored in the
 * channel's image folder by the create, or an image already stored (`nodeId`).
 */
export type ChatAttachmentCreate =
  { nodeId: string; name?: string } | { blobId: string; name?: string };

/** A `ChatMessage/set` create: the REST create body plus the image uploads. */
export type ChatMessageSetCreate = Omit<ChatMessageCreate, "attachments"> & {
  attachments?: ChatAttachmentCreate[];
};

export function meetChatHttpStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | undefined)?.status;
  return typeof status === "number" ? status : null;
}

/** 404: the server-side object (message/channel) is gone — safe to drop local state. */
export function isMeetChatGone(error: unknown): boolean {
  return meetChatHttpStatus(error) === 404;
}

/** Server pruned the change log — callers must fall back to a full resync. */
export function isMeetChatCannotCalculateChanges(error: unknown): boolean {
  return error instanceof MeetChatRequestError && error.code === "cannotCalculateChanges";
}

type MeetChatRequestOpts = {
  signal?: AbortSignal;
  /**
   * Someone is looking at what this read fills (the channel they opened): the traffic
   * governor sends it at once instead of queueing it with the background reads (#2827).
   */
  foreground?: boolean;
};

async function requestChatJson(
  path: string,
  method: "GET" | "POST",
  body?: unknown,
  opts?: MeetChatRequestOpts,
): Promise<unknown> {
  const headers = new Headers();
  if (opts?.foreground && method === "GET") headers.set(TRAFFIC_CLASS_HEADER, "foreground");
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const init: RequestInit = { method, signal: opts?.signal, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await wgwFetch(path, init);
  if (!res.ok) {
    let code: string | undefined;
    let detail: string | undefined;
    try {
      const errorBody = (await res.json()) as { code?: unknown };
      if (typeof errorBody.code === "string") code = errorBody.code;
      detail = apiErrorText(errorBody) ?? undefined;
    } catch {
      // Status alone is enough when the body is not JSON.
    }
    throw new MeetChatRequestError(
      `${method} ${path} failed (${res.status})`,
      res.status,
      code,
      detail,
    );
  }
  if (res.status === 204) return undefined;
  return wgwReadJson(res);
}

// --- wire → app mapping --------------------------------------------------------------------------

function channelKindFromWire(kind: WgwChatChannel["kind"]): MeetChannelKind {
  // "dm" collections stay cached but are surfaced by the DM rail (chunk G), so the
  // MeetChannel type only models channel|meeting; callers filter dm rows out first.
  return kind === "meeting" ? "meeting" : "channel";
}

function rightsFromWire(rights: WgwChatChannel["myRights"]): MeetChannelRights {
  return {
    mayReadItems: rights.mayReadItems,
    mayWriteAll: rights.mayWriteAll,
    mayShare: rights.mayShare,
    mayDelete: rights.mayDelete,
    ...(rights.mayRename !== undefined ? { mayRename: rights.mayRename } : {}),
  };
}

/** True for wire rows the Channels sidebar must not show (DM collections, chunk G). */
export function isWireDmChannel(row: WgwChatChannel): boolean {
  return row.kind === "dm";
}

export function meetChannelFromWire(row: WgwChatChannel): MeetChannel {
  return {
    id: row.id,
    name: row.name,
    color: row.color ?? null,
    kind: channelKindFromWire(row.kind),
    scope: row.scope,
    groupSlug: row.groupSlug,
    shareWith: (row.shareWith ?? null) as CollectionShareWith | null,
    isSharee: row.isSharee,
    ...(row.isDefault ? { isDefault: true } : {}),
    myRights: rightsFromWire(row.myRights),
    guestRoomCode: row.guestRoomCode ?? null,
    topic: row.topic ?? null,
    ...(row.projectId ? { projectId: row.projectId } : {}),
    ...(row.unreadCount !== undefined ? { unreadCount: row.unreadCount } : {}),
    ...(row.memberCount !== undefined ? { memberCount: row.memberCount } : {}),
    ...(row.members !== undefined ? { members: row.members } : {}),
  };
}

function epochMsFromUtc(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Wire → app message. `previews` holds the outside-link snapshots the server
 * embedded (#2492); an old server sends none. Internal links resolve locally.
 * `threadId` equals the thread-root `parentId` — the server model is single-level
 * (`RELATED-TO` always points at the thread root).
 */
export function chatMessageFromWire(row: WgwChatMessage): ChatMessage {
  const files = filesFromWire(row);
  return {
    id: row.id,
    channelId: row.channelId,
    authorId: row.authorId,
    authorName: row.authorName,
    body: row.body,
    createdAt: epochMsFromUtc(row.createdAt),
    editedAt: row.editedAt ? epochMsFromUtc(row.editedAt) : null,
    deletedAt: row.deletedAt ? epochMsFromUtc(row.deletedAt) : null,
    reactions: row.reactions.map((reaction) => ({
      emoji: reaction.emoji,
      authors: [...reaction.authors],
    })),
    mentions: row.mentions.map((mention) => ({
      id: mention.id,
      displayName: mention.displayName,
    })),
    // An old server sends no `previews`.
    previews: (row.previews ?? []).map(chatLinkPreviewFromWire),
    ...(row.attachments?.length
      ? { attachments: row.attachments.map(chatAttachmentFromWire) }
      : {}),
    ...(files.length ? { files } : {}),
    parentId: row.parentId ?? null,
    threadId: row.parentId ?? null,
    ...(row.replyCount !== undefined ? { replyCount: row.replyCount } : {}),
  };
}

function filesFromWire(row: WgwChatMessage): ChatFileRef[] {
  // An old server sends no `files`.
  return (row.files ?? []).map(chatFileRefFromWire);
}

/** `unavailable` carries nothing else, so nothing else is read. */
export function chatFileRefFromWire(row: WgwChatFileRef): ChatFileRef {
  if (row.state !== "open" || row.name === undefined) {
    return { nodeId: row.nodeId, state: "unavailable" };
  }
  return {
    nodeId: row.nodeId,
    state: "open",
    name: row.name,
    size: row.size ?? 0,
    ...(row.type ? { type: row.type } : {}),
  };
}

/** The send's `files`: ids and chosen grants only; the names stay on the client. */
export function chatFilesToWire(files: readonly ChatSendFile[]): WgwChatFileCreate[] {
  return files.map(({ nodeId, grants }) => ({
    nodeId,
    ...(grants?.length ? { grants } : {}),
  }));
}

export function chatAttachmentFromWire(row: WgwChatAttachment): ChatAttachment {
  return { nodeId: row.nodeId, name: row.name, type: row.type, size: row.size };
}

// --- channels ------------------------------------------------------------------------------------

export async function listChatChannels(opts?: MeetChatRequestOpts): Promise<WgwChatChannel[]> {
  const json = (await requestChatJson(
    "/chat/channels",
    "GET",
    undefined,
    opts,
  )) as ChatChannelListResponse;
  return Array.isArray(json?.list) ? json.list : [];
}

export async function getChatChannel(
  channelId: string,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatChannel> {
  return (await requestChatJson(
    `/chat/channels/${encodeURIComponent(channelId)}`,
    "GET",
    undefined,
    opts,
  )) as WgwChatChannel;
}

export async function createChatChannel(
  body: ChatChannelCreate,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatChannel> {
  const channel = await chatSetCreate<WgwChatChannel>("ChatChannel", body, opts);
  wakeAfterWrite(chatChannelWakeTargets(channel));
  return channel;
}

export async function patchChatChannel(
  channelId: string,
  patch: ChatChannelPatch,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatChannel> {
  const channel = await chatSetUpdate<WgwChatChannel>("ChatChannel", channelId, patch, opts);
  wakeAfterWrite(chatChannelWakeTargets(channel));
  return channel;
}

export async function deleteChatChannel(
  channelId: string,
  opts?: MeetChatRequestOpts,
): Promise<void> {
  const targets = cachedChatChannelWakeTargets(channelId);
  await chatSetDestroy("ChatChannel", channelId, opts);
  void targets.then(wakeAfterWrite);
}

/**
 * Find-or-create the 2-person DM channel with a workspace principal. Idempotent:
 * the dm- collection uri is a deterministic, order-independent hash of both
 * usernames, so either side opening the DM gets the same channel back.
 */
export async function openChatDm(
  principal: string,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatChannel> {
  return chatSetCreate<WgwChatChannel>("ChatChannel", { kind: "dm", principal }, opts);
}

/** `GET /chat/dm-people`: who the caller may message through a Project (#2841). */
export async function fetchChatDmPeople(
  opts?: MeetChatRequestOpts,
): Promise<{ username: string; displayName: string; origin: string }[]> {
  const body = (await requestChatJson("/chat/dm-people", "GET", undefined, opts)) as {
    list?: { username: string; displayName: string; origin: string }[];
  };
  return Array.isArray(body.list) ? body.list : [];
}

export async function listChatChannelChanges(
  since: string | null,
  opts?: MeetChatRequestOpts,
): Promise<ChatChannelChangesResponse> {
  const query = since ? `?since=${encodeURIComponent(since)}` : "";
  return (await requestChatJson(
    `/chat/channels/changes${query}`,
    "GET",
    undefined,
    opts,
  )) as ChatChannelChangesResponse;
}

// --- messages ------------------------------------------------------------------------------------

export type ListChatMessagesOptions = MeetChatRequestOpts & {
  /** Return messages after this ULID cursor (exclusive), ascending. */
  since?: string;
  /** The `nextCursor` of the previous page: return messages before it (exclusive) — history backfill. */
  cursor?: string;
  limit?: number;
};

export async function listChatMessages(
  channelId: string,
  opts?: ListChatMessagesOptions,
): Promise<Pick<ChatMessageListResponse, "list" | "nextCursor">> {
  const params = new URLSearchParams();
  if (opts?.since) params.set("since", opts.since);
  if (opts?.cursor) params.set("cursor", opts.cursor);
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const json = (await requestChatJson(
    `/chat/channels/${encodeURIComponent(channelId)}/messages${query}`,
    "GET",
    undefined,
    opts,
  )) as ChatMessageListResponse;
  return {
    list: Array.isArray(json?.list) ? json.list : [],
    nextCursor:
      typeof json?.nextCursor === "string" && json.nextCursor !== "" ? json.nextCursor : null,
  };
}

export async function sendChatMessage(
  channelId: string,
  body: ChatMessageSetCreate,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatMessage> {
  const message = await chatSetCreate<WgwChatMessage>("ChatMessage", { ...body, channelId }, opts);
  wakeAfterChatWrite(channelId);
  return message;
}

/** The send's `attachments`: an upload not stored yet goes by its blob, a stored image by its node. */
export function chatAttachmentsToWire(
  attachments: readonly ChatAttachment[],
): ChatAttachmentCreate[] {
  return attachments.map(({ nodeId, blobId, name }) =>
    !nodeId && blobId ? { blobId, name } : { nodeId, name },
  );
}

/**
 * What attaching these Drive files needs: who can open them, whether the sender may grant,
 * which Team or people lack access. Writes nothing.
 */
export async function checkChatFileAccess(
  channelId: string,
  nodeIds: string[],
  opts?: MeetChatRequestOpts,
): Promise<ChatFileAccessResult> {
  const json = (await requestChatJson(
    `/chat/channels/${encodeURIComponent(channelId)}/file-access`,
    "POST",
    { nodeIds },
    opts,
  )) as Partial<ChatFileAccessResponse> | undefined;
  return {
    nodes: Array.isArray(json?.nodes) ? json.nodes : [],
    notFound: Array.isArray(json?.notFound) ? json.notFound : [],
  };
}

/**
 * Upload one image for a message: the bytes go up as a JMAP blob of the caller's own
 * account. The message create names the blob, and the server then copies it into the
 * channel's hidden attachment folder, where every reader of the channel can read it.
 * Until then the attachment has no `nodeId`; this tab shows it from the file itself.
 */
export async function uploadChatImage(
  file: File,
  opts?: MeetChatRequestOpts,
): Promise<ChatAttachment> {
  const session = await driveJmapSession();
  const type = file.type || "application/octet-stream";
  const blobId = await uploadJmapBlob(session, file, type, opts?.signal);
  rememberPendingChatImage(blobId, file);
  return { nodeId: "", blobId, name: file.name, type, size: file.size };
}

/**
 * Uploads a queued image again, from the bytes the outbox row kept (`dataUrl`): the first
 * blob expires a day after the upload when nothing references it. Returns the fresh blob id.
 */
export async function reuploadChatImage(
  dataUrl: string,
  type: string,
  opts?: MeetChatRequestOpts,
): Promise<string> {
  const bytes = dataUrlToBlob(dataUrl, type);
  return uploadJmapBlob(await driveJmapSession(), bytes, type, opts?.signal);
}

export async function patchChatMessage(
  messageId: string,
  patch: ChatMessagePatch,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatMessage> {
  const message = await chatSetUpdate<WgwChatMessage>("ChatMessage", messageId, patch, opts);
  wakeAfterChatWrite(message.channelId ?? cachedChatMessageChannelId(messageId));
  return message;
}

export async function deleteChatMessage(
  messageId: string,
  opts?: MeetChatRequestOpts,
): Promise<void> {
  const channelId = cachedChatMessageChannelId(messageId);
  await chatSetDestroy("ChatMessage", messageId, opts);
  wakeAfterChatWrite(channelId);
}

export async function toggleChatReaction(
  messageId: string,
  emoji: string,
  opts?: MeetChatRequestOpts,
): Promise<WgwChatMessage> {
  const message = await chatSetUpdate<WgwChatMessage>(
    "ChatMessage",
    messageId,
    { toggleReaction: emoji },
    opts,
  );
  wakeAfterChatWrite(message.channelId ?? cachedChatMessageChannelId(messageId));
  return message;
}

export async function putChatReadMarker(
  channelId: string,
  /** `notificationIds`: the caller's inbox rows to mark read in the same post (#2986). */
  body: { lastReadTs: string; lastReadUid: string; notificationIds?: string[] },
  opts?: MeetChatRequestOpts,
): Promise<void> {
  // A ChatChannel/set update of the caller's own read marker; the inbox rows ride along.
  await chatSetUpdate<WgwChatChannel>("ChatChannel", channelId, { readMarker: body }, opts);
}

export async function listChatMessageChanges(
  channelId: string,
  since: string | null,
  opts?: MeetChatRequestOpts,
): Promise<ChatMessageChangesResponse> {
  const params = new URLSearchParams({ channelId });
  if (since) params.set("since", since);
  return (await requestChatJson(
    `/chat/messages/changes?${params.toString()}`,
    "GET",
    undefined,
    opts,
  )) as ChatMessageChangesResponse;
}
