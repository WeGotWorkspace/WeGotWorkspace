import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type {
  ChatAttachment,
  ChatMention,
  ChatMessage,
  ChatMessageSyncState,
  MeetDirectoryGroup,
  MeetRtcSettings,
} from "@/lib/models/meet-types";
import type { CollectionSharePrincipal } from "@/lib/sharing/collection-share";
import { isWireDmChannel, meetChannelFromWire, type WgwChatChannel } from "@/lib/api/wgw/meet-chat";
import { readMirrorSession, writeMirrorSession } from "@/lib/offline/core/mirror-cache";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { outboxEntityIdReader } from "@/lib/offline/core/outbox-entity-id";
import {
  enqueueOutboxMutation,
  isSyncNoticeOutboxRow,
  listOutboxMutationsForDomain,
  removeOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import {
  buildUiChannelIdMap,
  dmUnreadFromWireChannels,
  uiChatMessageFromMap,
  uiDmChannelIdForWire,
} from "@/lib/offline/meet-chat/meet-chat-dm";
import {
  MEET_CHAT_DOMAIN,
  meetChatChannelsTable,
  meetChatMessagesTable,
} from "@/lib/offline/meet-chat/meet-chat-schema";
import { rememberOfflineMeetChatUsername } from "@/lib/offline/core/offline-session";
import { takeExitChatDeletes } from "@/lib/offline/meet-chat/meet-chat-exit-deletes";

export {
  enqueueOutboxMutation,
  listOutboxMutations,
  markOutboxError,
  removeOutboxMutation,
} from "@/lib/offline/core/outbox-store";

const META_SESSION = "meet-chat:session";
const META_RTC = "meet-chat:rtc";
const META_DIRECTORY = "meet-chat:directory";
const META_GROUPS = "meet-chat:groups";

/**
 * Sync-token scope for the channel collection list (`ChatChannel/changes`).
 * Bump the suffix when cached channel rows need a field they lack: a new
 * scope has no token, so the next sync fetches every channel again. `v2`:
 * `members`, which the presence mesh needs to target previews.
 */
export const MEET_CHAT_CHANNELS_TOKEN_SCOPE = "__channels_v2__";

function metaKeyForSyncToken(scope: string): string {
  return `meet-chat:state:${scope}`;
}

function metaKeyForBackfill(channelId: string): string {
  return `meet-chat:backfill:${channelId}`;
}

function metaKeyForHistoryCapped(channelId: string): string {
  return `meet-chat:history-capped:${channelId}`;
}

// --- outbox payloads -----------------------------------------------------------------------------

export type MeetChatSendOutboxPayload = {
  messageId: string;
  channelId: string;
  body: string;
  parentId: string | null;
  /** Absent on rows queued before mentions were sent. */
  mentions?: ChatMention[];
  /**
   * Images already uploaded (upload needs the network). `dataUrl` keeps the bytes of an
   * image that only has a blob, which expires a day after the upload: a flush the server
   * refuses for it uploads the image again.
   */
  attachments?: (ChatAttachment & { dataUrl?: string })[];
  /**
   * Server-issued outside-link preview ids (#2492). They expire an hour after
   * the paste; a send that flushes later lands without its card.
   */
  previewIds?: string[];
};

export type MeetChatEditOutboxPayload = {
  messageId: string;
  body: string;
};

export type MeetChatDeleteOutboxPayload = {
  messageId: string;
};

export type MeetChatReactOutboxPayload = {
  messageId: string;
  emoji: string;
};

export type MeetChatReadMarkerOutboxPayload = {
  channelId: string;
  lastReadTs: string;
  lastReadUid: string;
};

/** Message id targeted by a meet-chat outbox row, or null for non-message ops. */
export const meetChatOutboxMessageId = outboxEntityIdReader(MEET_CHAT_DOMAIN, ["messageId"]);

export async function listMeetChatOutbox(username: string): Promise<OfflineOutboxRow[]> {
  return listOutboxMutationsForDomain(username, MEET_CHAT_DOMAIN);
}

/** Queued chat writes the sync notice counts: failed to send, waiting for a retry. */
export async function listFailedMeetChatOutbox(username: string): Promise<OfflineOutboxRow[]> {
  const rows = await listMeetChatOutbox(username);
  return rows.filter(isSyncNoticeOutboxRow);
}

/** True while the message's send is queued: the server has never seen it. */
export async function hasQueuedChatSend(username: string, messageId: string): Promise<boolean> {
  const rows = await listMeetChatOutbox(username);
  return rows.some((row) => row.op === "send" && meetChatOutboxMessageId(row) === messageId);
}

/** Queued writes that change what a message says, so its author sees them as not sent yet. */
const MESSAGE_CONTENT_OPS = new Set(["send", "edit", "delete"]);

/**
 * Each message's sync state from the queued rows (`ChatMessage.syncState`):
 * `failed` when one of its rows failed to sync (`isSyncNoticeOutboxRow`, the
 * same rows the sync notice counts), else `pending`. Reactions and read
 * markers are left out: they are not the message's content.
 */
export function chatMessageSyncStates(
  rows: readonly OfflineOutboxRow[],
): Map<string, ChatMessageSyncState> {
  const states = new Map<string, ChatMessageSyncState>();
  for (const row of rows) {
    if (!MESSAGE_CONTENT_OPS.has(row.op)) continue;
    const id = meetChatOutboxMessageId(row);
    if (!id || states.get(id) === "failed") continue;
    states.set(id, isSyncNoticeOutboxRow(row) ? "failed" : "pending");
  }
  return states;
}

/** Ids of the messages whose `send` is still queued (`ChatMessage.sendQueued`). */
function queuedSendIds(rows: readonly OfflineOutboxRow[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    const id = row.op === "send" ? meetChatOutboxMessageId(row) : undefined;
    if (id) ids.add(id);
  }
  return ids;
}

function withSyncStates(
  messages: ChatMessage[],
  states: ReadonlyMap<string, ChatMessageSyncState>,
  sendIds: ReadonlySet<string>,
): ChatMessage[] {
  return messages.map((message) => {
    const state = states.get(message.id);
    if (!state) return message;
    return {
      ...message,
      syncState: state,
      ...(sendIds.has(message.id) ? { sendQueued: true } : {}),
    };
  });
}

/**
 * Queue a message send. Sends never coalesce with other ops — the ULID is the
 * idempotency key, so a duplicated flush is safe by contract.
 */
export async function enqueueChatSend(
  username: string,
  payload: MeetChatSendOutboxPayload,
): Promise<void> {
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: MEET_CHAT_DOMAIN,
    op: "send",
    payload: JSON.stringify(payload),
  });
}

/**
 * Queue a body edit. When a `send` for the same ULID is still queued, the edit
 * merges into that send (the server has never seen the message — replaying
 * edit-before-create would 404). Otherwise later edits replace earlier queued
 * edits for the same message (LWW, matching the server's SEQUENCE rule).
 */
export async function enqueueChatEdit(
  username: string,
  payload: MeetChatEditOutboxPayload,
): Promise<void> {
  const rows = await listMeetChatOutbox(username);
  for (const row of rows) {
    if (meetChatOutboxMessageId(row) !== payload.messageId) continue;
    if (row.op === "send") {
      const send = JSON.parse(row.payload) as MeetChatSendOutboxPayload;
      const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
      await db.outbox.put({ ...row, payload: JSON.stringify({ ...send, body: payload.body }) });
      return;
    }
    if (row.op === "edit") {
      await removeOutboxMutation(username, row.id);
    }
  }
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: MEET_CHAT_DOMAIN,
    op: "edit",
    payload: JSON.stringify(payload),
  });
}

/**
 * Queue a delete tombstone. Drops every queued op for the message first; when a
 * queued `send` existed the server never saw the ULID, so no delete is queued at
 * all. Returns whether a server-side delete is still needed.
 */
export async function enqueueChatDelete(
  username: string,
  payload: MeetChatDeleteOutboxPayload,
): Promise<{ serverDeleteQueued: boolean }> {
  const rows = await listMeetChatOutbox(username);
  let hadQueuedSend = false;
  for (const row of rows) {
    if (meetChatOutboxMessageId(row) !== payload.messageId) continue;
    if (row.op === "send") hadQueuedSend = true;
    await removeOutboxMutation(username, row.id);
  }
  if (hadQueuedSend) return { serverDeleteQueued: false };
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: MEET_CHAT_DOMAIN,
    op: "delete",
    payload: JSON.stringify(payload),
  });
  return { serverDeleteQueued: true };
}

/**
 * Queue a reaction toggle. A queued toggle for the same `(messageId, emoji)`
 * cancels out (toggle twice = no-op) instead of replaying both — the server's
 * `(emoji, author)` set semantics make the pair a net zero.
 */
export async function enqueueChatReactionToggle(
  username: string,
  payload: MeetChatReactOutboxPayload,
): Promise<void> {
  const rows = await listMeetChatOutbox(username);
  for (const row of rows) {
    if (row.op !== "react" || meetChatOutboxMessageId(row) !== payload.messageId) continue;
    const queued = JSON.parse(row.payload) as MeetChatReactOutboxPayload;
    if (queued.emoji === payload.emoji) {
      await removeOutboxMutation(username, row.id);
      return;
    }
  }
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: MEET_CHAT_DOMAIN,
    op: "react",
    payload: JSON.stringify(payload),
  });
}

/** Queue a read marker; only the latest marker per channel survives. */
export async function enqueueChatReadMarker(
  username: string,
  payload: MeetChatReadMarkerOutboxPayload,
): Promise<void> {
  const rows = await listMeetChatOutbox(username);
  for (const row of rows) {
    if (row.op !== "readMarker") continue;
    const queued = JSON.parse(row.payload) as MeetChatReadMarkerOutboxPayload;
    if (queued.channelId === payload.channelId) {
      await removeOutboxMutation(username, row.id);
    }
  }
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: MEET_CHAT_DOMAIN,
    op: "readMarker",
    payload: JSON.stringify(payload),
  });
}

// --- channels ------------------------------------------------------------------------------------

/**
 * Channels are cached in **wire shape** (`WgwChatChannel`) so `dm` collections
 * survive round-trips for the DM rail (chunk G); `meetChannelFromWire` maps and
 * filters on read for the Channels sidebar.
 */
export async function upsertChatChannelInCache(
  username: string,
  channel: WgwChatChannel,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  await meetChatChannelsTable(db).put({ id: channel.id, data: JSON.stringify(channel) });
}

/** Drop a channel plus its cached messages, sync token and backfill marker. */
export async function removeChatChannelFromCache(
  username: string,
  channelId: string,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  // DM messages are cached under the virtual `dm:{peer}` id — resolve it from
  // the stored wire row before that row disappears.
  const stored = await meetChatChannelsTable(db).get(channelId);
  let uiChannelId: string | null = null;
  if (stored) {
    try {
      uiChannelId = uiDmChannelIdForWire(JSON.parse(stored.data) as WgwChatChannel);
    } catch {
      // Malformed row — fall through to the real-id delete only.
    }
  }
  await meetChatChannelsTable(db).delete(channelId);
  await meetChatMessagesTable(db).where("channelId").equals(channelId).delete();
  if (uiChannelId) {
    await meetChatMessagesTable(db).where("channelId").equals(uiChannelId).delete();
  }
  await db.meta.delete(metaKeyForSyncToken(channelId));
  await db.meta.delete(metaKeyForBackfill(channelId));
  await db.meta.delete(metaKeyForHistoryCapped(channelId));
  await db.meta.delete(metaKeyForMessageCursor(channelId));
}

export async function listCachedChatChannels(username: string): Promise<WgwChatChannel[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const rows = await meetChatChannelsTable(db).toArray();
  const parsed: WgwChatChannel[] = [];
  for (const row of rows) {
    try {
      parsed.push(JSON.parse(row.data) as WgwChatChannel);
    } catch {
      // Skip malformed rows; the next inbound sync rewrites them.
    }
  }
  return parsed.sort((a, b) => a.name.localeCompare(b.name));
}

/** Cached wire dm row for a peer principal, if the DM was ever provisioned. */
export async function findCachedDmChannelByPeer(
  username: string,
  peerPrincipalId: string,
): Promise<WgwChatChannel | undefined> {
  const channels = await listCachedChatChannels(username);
  return channels.find((row) => row.kind === "dm" && row.dmPeer === peerPrincipalId);
}

/** Real→virtual channel-id map over the cached channel list (dm rows only). */
export async function readUiChannelIdMap(username: string): Promise<Map<string, string>> {
  return buildUiChannelIdMap(await listCachedChatChannels(username));
}

/**
 * Re-key a wire-derived message onto its UI channel id: dm messages cache under
 * the virtual `dm:{peer}` id the workspace selects, everything else unchanged.
 */
export async function uiChatMessageForCache(
  username: string,
  message: ChatMessage,
): Promise<ChatMessage> {
  return uiChatMessageFromMap(message, await readUiChannelIdMap(username));
}

// --- messages ------------------------------------------------------------------------------------

export async function upsertChatMessageInCache(
  username: string,
  message: ChatMessage,
  pendingSync = false,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  // Derived from the outbox on every read: a stored copy would go stale.
  const { syncState: _syncState, sendQueued: _sendQueued, ...stored } = message;
  await meetChatMessagesTable(db).put({
    id: message.id,
    channelId: message.channelId,
    data: JSON.stringify(stored),
    pendingSync,
    createdAt: message.createdAt,
  });
}

/**
 * Create a row only when the id has none (a mesh preview, spec 5.3.1). An id
 * that already has a row is never touched: not overwritten, not flagged.
 * `unconfirmed` is the stamp that marks the row as created by a preview.
 */
export async function createChatMessageIfAbsent(
  username: string,
  message: ChatMessage,
  unconfirmed: number,
): Promise<"created" | "exists"> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const table = meetChatMessagesTable(db);
  const { syncState: _syncState, sendQueued: _sendQueued, ...stored } = message;
  return db.transaction("rw", table, async () => {
    if (await table.get(message.id)) return "exists";
    await table.put({
      id: message.id,
      channelId: message.channelId,
      data: JSON.stringify(stored),
      pendingSync: false,
      createdAt: message.createdAt,
      unconfirmed,
    });
    return "created";
  });
}

/**
 * Rewrite an existing row inside one transaction, keeping its `unconfirmed`
 * stamp: a peer's patch or reaction is as much a hint as the preview it edits,
 * and a server write racing it must not be re-flagged. `edit` sees the row as
 * stored right now and returns null to leave it alone. A row with a queued
 * local write is never touched.
 */
export async function rewriteCachedChatMessage(
  username: string,
  messageId: string,
  edit: (current: ChatMessage) => ChatMessage | null,
): Promise<boolean> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const table = meetChatMessagesTable(db);
  return db.transaction("rw", table, async () => {
    const row = await table.get(messageId);
    if (!row || row.pendingSync) return false;
    let current: ChatMessage;
    try {
      current = JSON.parse(row.data) as ChatMessage;
    } catch {
      return false;
    }
    const next = edit(current);
    if (!next) return false;
    const { syncState: _syncState, sendQueued: _sendQueued, ...stored } = next;
    await table.put({ ...row, data: JSON.stringify(stored), createdAt: next.createdAt });
    return true;
  });
}

export async function getCachedChatMessage(
  username: string,
  messageId: string,
): Promise<ChatMessage | undefined> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const row = await meetChatMessagesTable(db).get(messageId);
  if (!row) return undefined;
  try {
    return JSON.parse(row.data) as ChatMessage;
  } catch {
    return undefined;
  }
}

export async function removeChatMessageFromCache(
  username: string,
  messageId: string,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  await meetChatMessagesTable(db).delete(messageId);
}

function compareMessages(a: ChatMessage, b: ChatMessage): number {
  // Ordering: (createdAt, ULID) — mirrors the server's read-marker comparator.
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export async function listCachedChatMessages(username: string): Promise<ChatMessage[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const rows = await meetChatMessagesTable(db).toArray();
  const messages: ChatMessage[] = [];
  for (const row of rows) {
    try {
      messages.push(JSON.parse(row.data) as ChatMessage);
    } catch {
      // Skip malformed rows; the next inbound sync rewrites them.
    }
  }
  return messages.sort(compareMessages);
}

/** Ids of the messages cached under one UI channel id (`dm:{peer}` for a DM). */
export async function listCachedChatMessageIdsForChannel(
  username: string,
  uiChannelId: string,
): Promise<string[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  return meetChatMessagesTable(db).where("channelId").equals(uiChannelId).primaryKeys();
}

export async function listPendingChatMessageIds(username: string): Promise<string[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const rows = await meetChatMessagesTable(db)
    .filter((row) => row.pendingSync)
    .toArray();
  return rows.map((row) => row.id);
}

// --- sync tokens / backfill markers --------------------------------------------------------------

export async function readMeetChatSyncToken(
  username: string,
  scope: string,
): Promise<string | null> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const row = await db.meta.get(metaKeyForSyncToken(scope));
  return row?.value ?? null;
}

export async function writeMeetChatSyncToken(
  username: string,
  scope: string,
  token: string,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  await db.meta.put({ key: metaKeyForSyncToken(scope), value: token });
}

function metaKeyForMessageCursor(channelId: string): string {
  return `meet-chat:cursor:${channelId}`;
}

/**
 * Highest message ULID ingested for a channel — the `since` cursor for the
 * messages list endpoint (new messages only; edits ride the changes feed).
 */
export async function readChatChannelMessageCursor(
  username: string,
  channelId: string,
): Promise<string | null> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const row = await db.meta.get(metaKeyForMessageCursor(channelId));
  return row?.value ?? null;
}

export async function writeChatChannelMessageCursor(
  username: string,
  channelId: string,
  ulid: string,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const existing = await db.meta.get(metaKeyForMessageCursor(channelId));
  if (existing?.value && existing.value >= ulid) return;
  await db.meta.put({ key: metaKeyForMessageCursor(channelId), value: ulid });
}

export async function isChatChannelBackfilled(
  username: string,
  channelId: string,
): Promise<boolean> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const row = await db.meta.get(metaKeyForBackfill(channelId));
  return row?.value === "done";
}

export async function markChatChannelBackfilled(
  username: string,
  channelId: string,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  await db.meta.put({ key: metaKeyForBackfill(channelId), value: "done" });
}

/** The backfill stopped at the lean page cap: older history exists and is not cached. */
export async function isChatChannelHistoryCapped(
  username: string,
  channelId: string,
): Promise<boolean> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
  return (await db.meta.get(metaKeyForHistoryCapped(channelId)))?.value === "capped";
}

export async function setChatChannelHistoryCapped(
  username: string,
  channelId: string,
  capped: boolean,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
  if (capped) await db.meta.put({ key: metaKeyForHistoryCapped(channelId), value: "capped" });
  else await db.meta.delete(metaKeyForHistoryCapped(channelId));
}

// --- bootstrap meta ------------------------------------------------------------------------------

export async function writeMeetChatBootstrapMetaToCache(
  username: string,
  session: WorkspaceSession,
  rtc: MeetRtcSettings,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  await writeMirrorSession(db, META_SESSION, session);
  await writeMirrorSession(db, META_RTC, rtc);
  rememberOfflineMeetChatUsername(username);
}

/** Persist mention/DM-rail principals so the people list paints from Dexie. */
export async function writeMeetChatDirectoryToCache(
  username: string,
  directory: CollectionSharePrincipal[],
  groups: MeetDirectoryGroup[] | undefined,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  await db.meta.put({ key: META_DIRECTORY, value: JSON.stringify(directory) });
  // Unknown Teams (failed load) keep the cached list instead of reading as "no Team".
  if (groups !== undefined) await db.meta.put({ key: META_GROUPS, value: JSON.stringify(groups) });
}

export type MeetChatCachedBootstrap = {
  session: WorkspaceSession;
  rtc: MeetRtcSettings;
  channels: ReturnType<typeof meetChannelFromWire>[];
  messages: ChatMessage[];
  /** Live DM unread badge counts keyed by peer principal (chunk G). */
  dmUnread: Record<string, number>;
  /** Cached workspace principals for the DM rail / mentions; absent until first live fetch. */
  directory?: CollectionSharePrincipal[];
  groups?: MeetDirectoryGroup[];
};

function parseJsonMeta<T>(value: string | undefined): T | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

/**
 * Deletes the last page sent as it was left (`meet-chat-exit-deletes.ts`):
 * mark each message deleted and queue its delete, as an offline delete does.
 * The replay of a delete that did reach the server finds the message gone,
 * which counts as done.
 */
async function applyExitChatDeletes(username: string): Promise<void> {
  for (const messageId of takeExitChatDeletes(username)) {
    const existing = await getCachedChatMessage(username, messageId);
    const { serverDeleteQueued } = await enqueueChatDelete(username, { messageId });
    if (!serverDeleteQueued) {
      await removeChatMessageFromCache(username, messageId);
      continue;
    }
    if (!existing || existing.deletedAt) continue;
    await upsertChatMessageInCache(
      username,
      { ...existing, body: "", deletedAt: Date.now(), previews: [], mentions: [] },
      true,
    );
  }
}

/** Cache snapshot for offline mount; null until a live bootstrap has been cached. */
export async function readMeetChatBootstrapFromCache(
  username: string,
): Promise<MeetChatCachedBootstrap | null> {
  await applyExitChatDeletes(username);
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const session = await readMirrorSession<WorkspaceSession>(db, META_SESSION);
  const rtc = await readMirrorSession<MeetRtcSettings>(db, META_RTC);
  if (!session || !rtc) return null;
  const wireChannels = await listCachedChatChannels(username);
  const directory = parseJsonMeta<CollectionSharePrincipal[]>(
    (await db.meta.get(META_DIRECTORY))?.value,
  );
  const groups = parseJsonMeta<MeetDirectoryGroup[]>((await db.meta.get(META_GROUPS))?.value);
  const outbox = await listMeetChatOutbox(username);
  return {
    session,
    rtc,
    channels: wireChannels.filter((row) => !isWireDmChannel(row)).map(meetChannelFromWire),
    messages: withSyncStates(
      await listCachedChatMessages(username),
      chatMessageSyncStates(outbox),
      queuedSendIds(outbox),
    ),
    dmUnread: dmUnreadFromWireChannels(wireChannels),
    ...(directory !== undefined ? { directory } : {}),
    ...(groups !== undefined ? { groups } : {}),
  };
}
