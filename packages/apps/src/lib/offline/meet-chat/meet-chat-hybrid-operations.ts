import type {
  ChatAttachment,
  ChatLinkPreview,
  ChatMention,
  ChatMessage,
  MeetAppBootstrap,
  MeetChannel,
  MeetChannelPatchInput,
  MeetChannelWriteInput,
  MeetChatOperations,
} from "@/lib/models/meet-types";
import { pendingChatImage } from "@/lib/chat/pending-chat-images";
import { openChatFileRefs } from "@/lib/files/chat-file-refs";
import type { ChatSendFile } from "@/lib/models/chat-types";
import type { ChatChannelPatch } from "@wgw/openapi-types/chat-types";
import { requestLinkPreview } from "@/lib/api/wgw/link-previews";
import type { CollectionShareWith } from "@/lib/sharing/collection-share";
import { searchCollectionSharePrincipals } from "@/lib/api/wgw/calendar";
import {
  chatFilesToWire,
  chatAttachmentsToWire,
  checkChatFileAccess,
  chatMessageFromWire,
  createChatChannel,
  deleteChatChannel,
  deleteChatMessage,
  isMeetChatGone,
  listChatChannels,
  listChatMessages,
  meetChannelFromWire,
  meetChatHttpStatus,
  openChatDm,
  patchChatChannel,
  patchChatMessage,
  putChatReadMarker,
  sendChatMessage,
  toggleChatReaction,
  uploadChatImage,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";
import { createWgwDriveOperations } from "@/lib/api/wgw/drive";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { fetchMeetLiveBootstrap } from "@/lib/api/wgw/meet";
import { fetchMeetChatDirectory, type MeetChatDirectory } from "@/lib/api/wgw/meet-chat-directory";
import { isServerUnreachableError, readBrowserOnline } from "@/lib/offline/core/browser-online";
import { MEET_CHAT_DOMAIN } from "@/lib/offline/meet-chat/meet-chat-schema";
import {
  ConnectivitySyncRunner,
  ConnectivitySyncRunnerRegistry,
  withOutboxLock,
} from "@/lib/offline/core/connectivity-sync-runner";
import { createChatMessageUlid, isChatMessageUlid } from "@/lib/offline/meet-chat/chat-ulid";
import { notifyMeetChatCacheChanged } from "@/lib/offline/meet-chat/meet-chat-cache-changed";
import { resolveRestChannelId } from "@/lib/offline/meet-chat/meet-chat-dm-resolve";
import {
  findCachedChannelForUiId,
  latestCachedMessageForChannel,
  meetChatReadMarkerTarget,
  shouldSkipMeetChatReadMarker,
  zeroCachedChannelUnread,
  type MeetChatReadMarkerTarget,
} from "@/lib/offline/meet-chat/meet-chat-read-marker";
import { createReadMarkerCoalescer } from "@/lib/offline/meet-chat/meet-chat-read-marker-coalescer";
import {
  enqueueChatDelete,
  enqueueChatEdit,
  enqueueChatReactionToggle,
  enqueueChatReadMarker,
  enqueueChatSend,
  findCachedDmChannelByPeer,
  getCachedChatMessage,
  hasQueuedChatSend,
  readMeetChatBootstrapFromCache,
  removeChatChannelFromCache,
  removeChatMessageFromCache,
  uiChatMessageForCache,
  upsertChatChannelInCache,
  upsertChatMessageInCache,
  writeChatChannelMessageCursor,
  writeMeetChatBootstrapMetaToCache,
  writeMeetChatDirectoryToCache,
  type MeetChatCachedBootstrap,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import {
  flushMeetChatOutbox,
  type MeetChatOutboxFlushResult,
} from "@/lib/offline/meet-chat/meet-chat-outbox-flush";
import { readOfflineMeetChatUsername } from "@/lib/offline/core/offline-session";
import { rememberExitChatDelete } from "@/lib/offline/meet-chat/meet-chat-exit-deletes";
import { pageIsExiting } from "@/lib/page-exit";
import { OfflineNotCachedError } from "@/lib/offline/core/offline-not-cached-error";

export type MeetChatAuthor = {
  id: string;
  displayName: string;
};

const syncRunnerRegistry = new ConnectivitySyncRunnerRegistry<MeetChatOutboxFlushResult>(
  MEET_CHAT_DOMAIN,
);

export function getMeetChatSyncRunner(
  username: string,
): ConnectivitySyncRunner<MeetChatOutboxFlushResult> {
  return syncRunnerRegistry.getOrCreate(username, () => flushMeetChatOutbox(username));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

function rethrowUnlessOfflineQueue(error: unknown, signal?: AbortSignal): void {
  if (signal?.aborted) throw error;
  if (error instanceof DOMException && error.name === "AbortError") throw error;
  if (!isServerUnreachableError(error)) throw error;
}

/**
 * Queue instead of failing the write. Auth (401/403) and semantic rejections
 * (4xx, a plain 500) stay thrown; an unreachable server (network failure, timeout,
 * host 502/503/504) enqueues — message ops replay
 * idempotently (client ULIDs / tombstones / toggle pair-cancel).
 */
function shouldQueueChatWrite(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  if (error instanceof DOMException && error.name === "AbortError") return false;
  const status = meetChatHttpStatus(error);
  if (status === 401 || status === 403) return false;
  return isServerUnreachableError(error);
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** A queued image that only has a blob keeps its bytes, so a flush after the blob expired can upload again. */
async function withQueuedImageBytes(attachments: ChatAttachment[]) {
  return Promise.all(
    attachments.map(async (attachment) => {
      const image = attachment.nodeId ? undefined : pendingChatImage(attachment.blobId);
      return image ? { ...attachment, dataUrl: await readAsDataUrl(image) } : attachment;
    }),
  );
}

function buildOptimisticMessage(
  author: MeetChatAuthor,
  channelId: string,
  body: string,
  parentId: string | null,
  id: string,
  mentions: ChatMention[],
  attachments: ChatAttachment[],
  previews: ChatLinkPreview[],
  files: ChatSendFile[],
): ChatMessage {
  return {
    id,
    channelId,
    authorId: author.id,
    authorName: author.displayName,
    body: body.trim(),
    createdAt: Date.now(),
    reactions: [],
    mentions,
    previews,
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files: openChatFileRefs(files) } : {}),
    parentId,
    threadId: parentId,
    replyCount: 0,
  };
}

async function bumpParentReplyCount(username: string, parentId: string | null): Promise<void> {
  if (!parentId) return;
  const parent = await getCachedChatMessage(username, parentId);
  if (!parent) return;
  await upsertChatMessageInCache(username, {
    ...parent,
    replyCount: (parent.replyCount ?? 0) + 1,
  });
}

function toggleReactionLocally(message: ChatMessage, emoji: string, authorId: string): ChatMessage {
  const reactions = message.reactions.map((row) => ({ ...row, authors: [...row.authors] }));
  const existing = reactions.find((row) => row.emoji === emoji);
  if (!existing) {
    reactions.push({ emoji, authors: [authorId] });
  } else if (existing.authors.includes(authorId)) {
    existing.authors = existing.authors.filter((id) => id !== authorId);
  } else {
    existing.authors.push(authorId);
  }
  return { ...message, reactions: reactions.filter((row) => row.authors.length > 0) };
}

/** UI `CollectionShareWith` → wire `ChatChannelPatch["shareWith"]` (full rights rows). */
function wireShareWithFromCollection(
  shareWith: CollectionShareWith,
): NonNullable<ChatChannelPatch["shareWith"]> {
  const out: NonNullable<ChatChannelPatch["shareWith"]> = {};
  for (const [principal, rights] of Object.entries(shareWith)) {
    if (rights === null) {
      out[principal] = null;
      continue;
    }
    out[principal] = {
      mayRead: rights.mayRead !== false,
      mayWrite: Boolean(rights.mayWrite ?? rights.mayWriteAll),
      mayShare: rights.mayShare === true,
      mayDelete: rights.mayDelete === true,
    };
  }
  return out;
}

function wireChannelPatchFromInput(patch: MeetChannelPatchInput): ChatChannelPatch {
  return {
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.color !== undefined ? { color: patch.color } : {}),
    ...(patch.groupSlug !== undefined ? { groupSlug: patch.groupSlug } : {}),
    ...(patch.shareWith !== undefined
      ? { shareWith: patch.shareWith ? wireShareWithFromCollection(patch.shareWith) : null }
      : {}),
  };
}

export function createHybridMeetChatOperations(
  username: string,
  author: MeetChatAuthor,
): MeetChatOperations {
  const runner = getMeetChatSyncRunner(username);
  const lastReadByChannel = new Map<string, MeetChatReadMarkerTarget>();

  /**
   * One read-marker post for `channelId`. With `notificationIds` it also marks
   * those inbox rows read on the server (#2986) and resolves true; it then
   * posts even when the marker did not move. Offline the marker is queued and
   * the rows are left to the inbox's own ack (false).
   */
  const sendReadMarker = async (channelId: string, notificationIds: string[]): Promise<boolean> => {
    const latest = await latestCachedMessageForChannel(username, channelId);
    const cached = await findCachedChannelForUiId(username, channelId);
    const unreadCount = cached?.unreadCount ?? 0;
    const target = meetChatReadMarkerTarget(latest);
    if (
      notificationIds.length === 0 &&
      shouldSkipMeetChatReadMarker(unreadCount, target, lastReadByChannel.get(channelId))
    ) {
      return false;
    }
    await zeroCachedChannelUnread(username, channelId);
    const rememberAndQueue = async () => {
      lastReadByChannel.set(channelId, target);
      await enqueueChatReadMarker(username, {
        channelId,
        lastReadTs: target.lastReadTs,
        lastReadUid: target.lastReadUid,
      });
    };
    if (!readBrowserOnline()) {
      await rememberAndQueue();
      return false;
    }
    try {
      const restChannelId = await resolveRestChannelId(username, channelId);
      await putChatReadMarker(restChannelId, {
        ...target,
        ...(notificationIds.length ? { notificationIds } : {}),
      });
      await zeroCachedChannelUnread(username, channelId);
      lastReadByChannel.set(channelId, target);
      await runner.flush();
      return notificationIds.length > 0;
    } catch (error) {
      if (!shouldQueueChatWrite(error)) rethrowUnlessOfflineQueue(error);
      await rememberAndQueue();
      return false;
    }
  };
  const readMarkers = createReadMarkerCoalescer(sendReadMarker);

  const sendMessageHybrid = async (
    channelId: string,
    body: string,
    parentId: string | null,
    messageId?: string,
    mentions: ChatMention[] = [],
    attachments: ChatAttachment[] = [],
    previews: ChatLinkPreview[] = [],
    files: ChatSendFile[] = [],
  ): Promise<ChatMessage> => {
    // A caller that already echoed its id keeps it; anything that is not a
    // ULID would be rejected by the create call, so mint a fresh one.
    const id = messageId && isChatMessageUlid(messageId) ? messageId : createChatMessageUlid();
    // The optimistic message keeps the UI channel id (virtual `dm:{peer}` for
    // DM sends) so the workspace applies it to the open conversation.
    const optimistic = buildOptimisticMessage(
      author,
      channelId,
      body,
      parentId,
      id,
      mentions,
      attachments,
      previews,
      files,
    );
    const previewIds = previews.flatMap((preview) => (preview.id ? [preview.id] : []));
    const queueSend = async (): Promise<ChatMessage> => {
      await upsertChatMessageInCache(username, optimistic, true);
      await bumpParentReplyCount(username, parentId);
      await enqueueChatSend(username, {
        messageId: id,
        channelId,
        body: optimistic.body,
        parentId,
        ...(mentions.length ? { mentions } : {}),
        ...(attachments.length ? { attachments: await withQueuedImageBytes(attachments) } : {}),
        ...(previewIds.length ? { previewIds } : {}),
      });
      notifyMeetChatCacheChanged(username);
      return { ...optimistic, syncState: "pending", sendQueued: true };
    };
    // Files go up with their grants in one request and never wait in the outbox, so a queued
    // message cannot drop them. The composer refuses an offline send; this is the backstop.
    if (files.length && !readBrowserOnline()) throw new Error("Files need a connection");
    if (!readBrowserOnline()) return queueSend();
    try {
      // DM sends find-or-create the real dm- collection first (idempotent).
      const restChannelId = await resolveRestChannelId(username, channelId);
      const saved = await uiChatMessageForCache(
        username,
        chatMessageFromWire(
          await sendChatMessage(restChannelId, {
            id,
            body: optimistic.body,
            ...(parentId ? { parentId } : {}),
            ...(mentions.length ? { mentions } : {}),
            ...(attachments.length ? { attachments: chatAttachmentsToWire(attachments) } : {}),
            ...(files.length ? { files: chatFilesToWire(files) } : {}),
            ...(previewIds.length ? { previewIds } : {}),
          }),
        ),
      );
      await upsertChatMessageInCache(username, saved, false);
      await writeChatChannelMessageCursor(username, restChannelId, saved.id);
      await bumpParentReplyCount(username, parentId);
      notifyMeetChatCacheChanged(username);
      await runner.flush();
      return saved;
    } catch (error) {
      if (files.length) throw error;
      if (!shouldQueueChatWrite(error)) rethrowUnlessOfflineQueue(error);
      return queueSend();
    }
  };

  /**
   * True when a write to this message has to queue: offline, or its send is
   * still queued, so the server does not have the message yet (an edit merges
   * into that send, a delete cancels it, a reaction goes after it).
   */
  const mustQueue = async (messageId: string): Promise<boolean> =>
    !readBrowserOnline() || (await hasQueuedChatSend(username, messageId));

  /**
   * Run `queue` when the write has to queue, deciding under the outbox lock.
   * A flush holds that lock while it replays the send, then drops the row it
   * read: an edit merged or a delete cancelled meanwhile would be lost. Waiting
   * for the lock means the send row is either still there (merge, cancel) or
   * gone (the server has the message). Returns undefined when it need not queue;
   * the caller then writes to the server, outside the lock.
   */
  const queueUnderLock = <T>(
    messageId: string,
    queue: () => Promise<T>,
  ): Promise<{ value: T } | undefined> =>
    withOutboxLock(MEET_CHAT_DOMAIN, username, async () =>
      (await mustQueue(messageId)) ? { value: await queue() } : undefined,
    );

  /**
   * An edit or reaction online: cache the server's answer, or queue the write
   * when the network or the server fails for now. A message gone on the
   * server leaves the cache.
   */
  const writeMessage = async (
    messageId: string,
    request: () => Promise<WgwChatMessage>,
    queue: () => Promise<ChatMessage>,
  ): Promise<ChatMessage> => {
    const queued = await queueUnderLock(messageId, queue);
    if (queued) return queued.value;
    try {
      const saved = await uiChatMessageForCache(username, chatMessageFromWire(await request()));
      await upsertChatMessageInCache(username, saved, false);
      notifyMeetChatCacheChanged(username);
      await runner.flush();
      return saved;
    } catch (error) {
      if (isMeetChatGone(error)) {
        await removeChatMessageFromCache(username, messageId);
        throw error;
      }
      if (!shouldQueueChatWrite(error)) rethrowUnlessOfflineQueue(error);
      return queue();
    }
  };

  return {
    newMessageId: () => createChatMessageUlid(),
    sendMessage: async (channelId, body, opts) =>
      sendMessageHybrid(
        channelId,
        body,
        opts?.parentId ?? null,
        opts?.messageId,
        opts?.mentions ?? [],
        opts?.attachments ?? [],
        opts?.previews ?? [],
        opts?.files ?? [],
      ),
    checkFileAccess: async (channelId, nodeIds, signal) =>
      checkChatFileAccess(await resolveRestChannelId(username, channelId), nodeIds, { signal }),
    // Offline there is no card: the message goes without one (#2492).
    requestLinkPreview: async (url, signal) =>
      readBrowserOnline() ? requestLinkPreview(url, signal) : null,
    // The upload is the sender's own blob; the send stores it in the channel (DMs included).
    uploadImage: async (_channelId, file, opts) => uploadChatImage(file, opts),
    imageDrive: createWgwDriveOperations("/"),
    reply: async (parentId, body, opts) => {
      const parent = await getCachedChatMessage(username, parentId);
      if (!parent) throw new Error(`Unknown message ${parentId}`);
      // RELATED-TO always points at the thread root (single-level threads).
      const rootId = parent.parentId ?? parent.id;
      return sendMessageHybrid(parent.channelId, body, rootId, undefined, opts?.mentions ?? []);
    },
    editMessage: async (messageId, body) => {
      const existing = await getCachedChatMessage(username, messageId);
      const optimistic: ChatMessage | undefined = existing
        ? { ...existing, body: body.trim(), editedAt: Date.now() }
        : undefined;
      const queueEdit = async (): Promise<ChatMessage> => {
        if (!optimistic) throw new Error(`Unknown message ${messageId}`);
        await upsertChatMessageInCache(username, optimistic, true);
        await enqueueChatEdit(username, { messageId, body: optimistic.body });
        notifyMeetChatCacheChanged(username);
        // The edit may have merged into a queued send: the message is still unsent.
        const sendQueued = await hasQueuedChatSend(username, messageId);
        return { ...optimistic, syncState: "pending", ...(sendQueued ? { sendQueued } : {}) };
      };
      return writeMessage(messageId, () => patchChatMessage(messageId, { body }), queueEdit);
    },
    deleteMessage: async (messageId, opts) => {
      // Leaving the page (#1794): the request goes out before any IndexedDB read
      // or lock wait, and the delete is remembered synchronously for the next
      // page (`meet-chat-exit-deletes.ts`). A reload served from the service
      // worker replaces this page before those reads settle. A delete held in
      // the Undo window is of a message the server has: the caller cancels a
      // queued send at once instead.
      let exitRequest: Promise<void> | null = null;
      if (pageIsExiting() && readBrowserOnline() && !opts?.signal?.aborted) {
        exitRequest = deleteChatMessage(messageId, opts);
        exitRequest.catch(() => undefined);
        rememberExitChatDelete(username, messageId);
      }
      const existing = await getCachedChatMessage(username, messageId);
      const tombstone: ChatMessage | undefined = existing
        ? { ...existing, body: "", deletedAt: Date.now(), previews: [], mentions: [] }
        : undefined;
      const queueDelete = async (): Promise<void> => {
        // Undo can land while this waits for the send lock: then nothing is queued.
        throwIfAborted(opts?.signal);
        const { serverDeleteQueued } = await enqueueChatDelete(username, { messageId });
        if (!serverDeleteQueued) {
          // The message only ever existed locally (queued send) — drop it fully.
          await removeChatMessageFromCache(username, messageId);
          notifyMeetChatCacheChanged(username);
          return;
        }
        if (tombstone) await upsertChatMessageInCache(username, tombstone, true);
        notifyMeetChatCacheChanged(username);
      };
      if (!exitRequest && (await queueUnderLock(messageId, queueDelete))) return;
      try {
        throwIfAborted(opts?.signal);
        await (exitRequest ?? deleteChatMessage(messageId, opts));
        if (tombstone) await upsertChatMessageInCache(username, tombstone, false);
        notifyMeetChatCacheChanged(username);
        await runner.flush();
      } catch (error) {
        if (isMeetChatGone(error)) {
          await removeChatMessageFromCache(username, messageId);
          return;
        }
        if (!shouldQueueChatWrite(error, opts?.signal)) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
        await queueDelete();
      }
    },
    react: async (messageId, emoji) => {
      const existing = await getCachedChatMessage(username, messageId);
      if (!existing) throw new Error(`Unknown message ${messageId}`);
      const optimistic = toggleReactionLocally(existing, emoji, author.id);
      const queueReact = async (): Promise<ChatMessage> => {
        await upsertChatMessageInCache(username, optimistic, true);
        await enqueueChatReactionToggle(username, { messageId, emoji });
        notifyMeetChatCacheChanged(username);
        return optimistic;
      };
      return writeMessage(messageId, () => toggleChatReaction(messageId, emoji), queueReact);
    },
    openDm: async (principalId: string) => {
      // Find-or-create the DM with a workspace principal: cached hit is free
      // (and works offline); otherwise the idempotent POST /chat/dms provisions
      // the collection shared to both members and the row is cached for the
      // rail, sends, and calls.
      const cached = await findCachedDmChannelByPeer(username, principalId);
      if (cached) return meetChannelFromWire(cached);
      if (!readBrowserOnline()) {
        throw new Error("Starting a new direct message requires a connection.");
      }
      const created = await openChatDm(principalId);
      await upsertChatChannelInCache(username, created);
      return meetChannelFromWire(created);
    },
    createChannel: async (input: MeetChannelWriteInput) => {
      if (!readBrowserOnline()) {
        throw new Error("Creating a channel requires a connection.");
      }
      const created = await createChatChannel({
        name: input.name,
        kind: input.kind,
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.groupSlug !== undefined ? { groupSlug: input.groupSlug } : {}),
        ...(input.guestRoomCode !== undefined ? { guestRoomCode: input.guestRoomCode } : {}),
      });
      await upsertChatChannelInCache(username, created);
      return meetChannelFromWire(created);
    },
    patchChannel: async (channelId, patch) => {
      if (!readBrowserOnline()) {
        throw new Error("Channel settings require a connection.");
      }
      const updated = await patchChatChannel(channelId, wireChannelPatchFromInput(patch));
      await upsertChatChannelInCache(username, updated);
      return meetChannelFromWire(updated);
    },
    patchChannelShareWith: async (channelId, shareWith) => {
      if (!readBrowserOnline()) {
        throw new Error("Sharing requires a connection.");
      }
      const updated = await patchChatChannel(channelId, {
        shareWith: wireShareWithFromCollection(shareWith),
      });
      await upsertChatChannelInCache(username, updated);
      return meetChannelFromWire(updated);
    },
    deleteChannel: async (channelId) => {
      if (!readBrowserOnline()) {
        throw new Error("Deleting a channel requires a connection.");
      }
      try {
        await deleteChatChannel(channelId);
      } catch (error) {
        if (!isMeetChatGone(error)) throw error;
      }
      await removeChatChannelFromCache(username, channelId);
    },
    searchSharePrincipals: (query) => searchCollectionSharePrincipals(query, username),
    markChannelRead: async (channelId) => {
      if (!channelId) return;
      const cached = await findCachedChannelForUiId(username, channelId);
      if ((cached?.unreadCount ?? 0) > 0) {
        // The server still counts unread here: post even if the marker looks sent.
        lastReadByChannel.delete(channelId);
        await zeroCachedChannelUnread(username, channelId);
      }
      // The post waits a moment so the notification rows of the same message
      // go with it (#2986); the local count is zero already.
      void readMarkers.request(channelId);
    },
    clearChannelNotifications: (channelId, notificationIds) =>
      readMarkers.request(channelId, notificationIds),
  };
}

// --- bootstrap -----------------------------------------------------------------------------------

export function meetChatBootstrapFromCached(cached: MeetChatCachedBootstrap): MeetAppBootstrap {
  const channels: MeetChannel[] = cached.channels;
  return {
    session: cached.session,
    data: {
      defaultDisplayName:
        cached.session.user.displayName || cached.session.user.username || "Guest",
      rtc: cached.rtc,
      channels,
      messages: cached.messages,
      dmUnread: cached.dmUnread,
      ...(cached.directory !== undefined ? { directory: cached.directory } : {}),
      ...(cached.groups !== undefined ? { groups: cached.groups } : {}),
    },
  };
}

function cachedDirectorySnapshot(cached: MeetChatCachedBootstrap | null): MeetChatDirectory | null {
  if (!cached || cached.directory === undefined) return null;
  return {
    directory: cached.directory,
    ...(cached.groups !== undefined ? { groups: cached.groups } : {}),
  };
}

/**
 * An external account keeps no device copy (#2840 chunk F), so its channels and their
 * messages come from the server on every load and nothing is written locally. A Project
 * collaborator (#2841) reads and posts in the Project channel; a channel whose history
 * fails to load opens empty rather than failing the whole page.
 */
async function fetchMeetChatServerBootstrap(base: MeetAppBootstrap): Promise<MeetAppBootstrap> {
  const [channels, { directory, groups }] = await Promise.all([
    listChatChannels(),
    fetchMeetChatDirectory(),
  ]);
  const histories = await Promise.all(
    channels.map((channel) =>
      listChatMessages(channel.id)
        .then((result) => result.list.map(chatMessageFromWire))
        .catch(() => [] as ChatMessage[]),
    ),
  );
  return {
    ...base,
    data: {
      ...base.data,
      channels: channels.map(meetChannelFromWire),
      messages: histories.flat(),
      directory,
      groups,
    },
  };
}

/**
 * Chat writes for an external account: straight to the server, never queued, nothing in
 * IndexedDB. A send that fails throws, so the composer shows it instead of a row nobody got.
 */
export function createExternalMeetChatOperations(author: MeetChatAuthor): MeetChatOperations {
  return {
    newMessageId: () => createChatMessageUlid(),
    sendMessage: async (channelId, body, opts) => {
      const id =
        opts?.messageId && isChatMessageUlid(opts.messageId)
          ? opts.messageId
          : createChatMessageUlid();
      const mentions = opts?.mentions ?? [];
      const saved = chatMessageFromWire(
        await sendChatMessage(channelId, {
          id,
          body: body.trim(),
          ...(opts?.parentId ? { parentId: opts.parentId } : {}),
          ...(mentions.length ? { mentions } : {}),
        }),
      );
      return { ...saved, authorName: saved.authorName || author.displayName };
    },
    editMessage: async (messageId, body) =>
      chatMessageFromWire(await patchChatMessage(messageId, { body })),
    deleteMessage: async (messageId, opts) => deleteChatMessage(messageId, opts),
    react: async (messageId, emoji) =>
      chatMessageFromWire(await toggleChatReaction(messageId, emoji)),
  };
}

/**
 * Live bootstrap: session + RTC from Meet REST, chat rows from Dexie.
 * The DM rail is directory principals — return those as soon as cache or the
 * directory fetch has them. Do not wait on inbound history backfill; flush +
 * REST inbound run after first paint from `useMeetChatAPI`.
 */
export async function fetchMeetChatHybridBootstrap(): Promise<MeetAppBootstrap> {
  const base = await fetchMeetLiveBootstrap();
  const username = base.session.user.username;
  if (!username) {
    throw new Error("Meet chat bootstrap missing username");
  }
  if (isExternalAccount()) return fetchMeetChatServerBootstrap(base);
  const directoryPromise = fetchMeetChatDirectory().then(async (result) => {
    await writeMeetChatDirectoryToCache(username, result.directory, result.groups);
    return result;
  });
  await writeMeetChatBootstrapMetaToCache(username, base.session, base.data.rtc);
  const cached = await readMeetChatBootstrapFromCache(username);
  const fromCache = cachedDirectorySnapshot(cached);
  const { directory, groups } = fromCache ?? (await directoryPromise);
  if (fromCache) {
    void directoryPromise.catch(() => undefined);
  }
  const snapshot = (await readMeetChatBootstrapFromCache(username)) ?? cached;
  if (!snapshot) {
    return { ...base, data: { ...base.data, directory, groups } };
  }
  return meetChatBootstrapFromCached({
    ...snapshot,
    session: base.session,
    rtc: base.data.rtc,
    directory,
    groups,
  });
}

/** Re-reads who the caller may message and stores it, so a closed Project DM leaves the rail. */
export async function refreshMeetChatDirectoryCache(username: string): Promise<void> {
  const result = await fetchMeetChatDirectory();
  await writeMeetChatDirectoryToCache(username, result.directory, result.groups);
}

export async function loadMeetChatBootstrapHybrid(): Promise<MeetAppBootstrap> {
  if (!readBrowserOnline()) {
    const username = readOfflineMeetChatUsername();
    if (username) {
      const cached = await readMeetChatBootstrapFromCache(username);
      if (cached) return meetChatBootstrapFromCached(cached);
    }
    throw new OfflineNotCachedError("chat");
  }
  return fetchMeetChatHybridBootstrap();
}
