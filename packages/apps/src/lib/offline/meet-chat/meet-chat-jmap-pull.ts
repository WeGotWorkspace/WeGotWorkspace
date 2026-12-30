import {
  chatMessageFromWire,
  type WgwChatChannel,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";
import {
  chatChannelPageOptions,
  meetChatJmap,
  type MeetChatJmap,
} from "@/lib/api/wgw/meet-chat-jmap";
import {
  CHAT_USING,
  CORE_CAPABILITY,
  JmapMethodError,
  type JmapInvocation,
  type JmapMethodErrorArgs,
  type JmapResponse,
} from "@/lib/jmap-client";
import { pullChangesRound } from "@/lib/jmap-client/adapter/changes-round";
import { maxObjectsInGet } from "@/lib/jmap-client/core/get-chunks";
import { walkQueryPages } from "@/lib/jmap-client/core/query-pages";
import { readOpenedItemIds } from "@/lib/offline/core/opened-items";
import { syncScope } from "@/lib/offline/core/lean-sync";
import {
  ingestRemoteChatChannel,
  ingestRemoteChatChannelDestroyed,
  ingestRemoteChatMessage,
  ingestRemoteChatMessageDestroyed,
  listChatMessageIdsBlockingSyncToken,
  readChatProtectedMessageIds,
} from "@/lib/offline/meet-chat/meet-chat-jmap-inbound";
import {
  listUnconfirmedChatMessageIds,
  settleUnconfirmedChatMessages,
} from "@/lib/offline/meet-chat/meet-chat-unconfirmed";
import {
  clearChatChannelBackfilled,
  listCachedChatChannels,
  listCachedChatMessageIdsForChannel,
  markChatChannelBackfilled,
  MEET_CHAT_JMAP_STATE_SCOPES,
  readMeetChatSyncToken,
  readUiChannelIdMap,
  setChatChannelHistoryCapped,
  writeMeetChatSyncToken,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";

/**
 * Chat inbound over JMAP (#3218): one account cursor and batched history reads, so
 * the requests of a pull do not grow with the number of channels.
 *
 * - {@link pullMeetChatChanges}: `ChatChannel/changes` + `/get` and
 *   `ChatMessage/changes` + `/get` from the stored cursor, in one request
 *   ({@link pullChangesRound}). Opening Meet, a push wake and the backup poll all
 *   run this. With no cursor, or after `cannotCalculateChanges`, a snapshot lists
 *   the channels one `ChatChannel/query` page at a time and stores the current
 *   states; every channel's history is then listed again, because the changes
 *   before that state were never read.
 * - {@link pullChatHistories}: per channel `ChatMessage/query` (`inChannel`, the
 *   newest window through a negative `position`) and `ChatMessage/get` by result
 *   reference, for as many channels per request as `maxCallsInRequest` allows.
 */

const TYPES = ["ChatChannel", "ChatMessage"] as const;
type ChatType = (typeof TYPES)[number];
type AccountCursor = Record<ChatType, string>;

/** Safety cap on history windows per channel inside one pass. */
const MAX_HISTORY_PAGES = 500;
/** RFC 8620 sets no default; the WGW server advertises 32. */
const DEFAULT_MAX_CALLS_IN_REQUEST = 16;

export type MeetChatPullResult = {
  changed: boolean;
  usedFullResync: boolean;
  /** Channels the server removed or the user lost access to in this pull. */
  destroyedChannels: string[];
};

export type ChatHistoryResult = { changed: boolean };

/**
 * Which channel's history goes first, and what runs after each one (#2827).
 * `opened` is read again before every request, so a channel opened while a walk
 * runs is next; it may be a UI id (`dm:{peer}`) or a server id.
 */
export type ChatHistoryOrder = {
  opened?: () => string | null;
  /** `changed`: the channel's history wrote something to the cache. */
  onChannel?: (channelId: string, changed: boolean) => Promise<void>;
};

async function readAccountCursor(username: string): Promise<AccountCursor | null> {
  const channel = await readMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatChannel);
  const message = await readMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatMessage);
  return channel && message ? { ChatChannel: channel, ChatMessage: message } : null;
}

async function writeAccountCursor(username: string, cursor: AccountCursor): Promise<void> {
  await writeMeetChatSyncToken(
    username,
    MEET_CHAT_JMAP_STATE_SCOPES.ChatChannel,
    cursor.ChatChannel,
  );
  await writeMeetChatSyncToken(
    username,
    MEET_CHAT_JMAP_STATE_SCOPES.ChatMessage,
    cursor.ChatMessage,
  );
}

/** Forget the account cursor: the next pull lists every channel and its history again. */
export async function resetMeetChatCursor(username: string): Promise<void> {
  await writeMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatChannel, "");
  await writeMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatMessage, "");
}

/** The stored cursor, for the live adapter to start from without a request. */
export function readMeetChatCursor(username: string): Promise<AccountCursor | null> {
  return readAccountCursor(username);
}

function maxCallsInRequest(jmap: MeetChatJmap): number {
  const core = jmap.client.session.capabilities[CORE_CAPABILITY] as
    Record<string, unknown> | undefined;
  const value = Number(core?.maxCallsInRequest);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_MAX_CALLS_IN_REQUEST;
}

/** The answer to one call of a request; a method error throws. */
function answerOf<T>(response: JmapResponse, callId: string, name: string): T {
  const invocation = response.methodResponses.find(([, , id]) => id === callId);
  if (!invocation) throw new JmapMethodError(name, callId, { type: "serverFail" });
  if (invocation[0] === "error") {
    throw new JmapMethodError(name, callId, invocation[1] as JmapMethodErrorArgs);
  }
  return invocation[1] as T;
}

/** Unconfirmed mesh previews per UI channel id (#2589). */
async function unconfirmedByChannel(username: string): Promise<Map<string, string[]>> {
  const uiIdByChannel = await readUiChannelIdMap(username);
  const out = new Map<string, string[]>();
  for (const channel of await listCachedChatChannels(username)) {
    const uiChannelId = uiIdByChannel.get(channel.id) ?? channel.id;
    const ids = await listUnconfirmedChatMessageIds(username, uiChannelId);
    if (ids.length > 0) out.set(uiChannelId, ids);
  }
  return out;
}

/**
 * Pull what changed since the stored cursor, in one request, and store the new
 * cursor once every change is in the cache. A change skipped because a queued
 * write of the same message holds it keeps the old cursor, so it is read again.
 */
export async function pullMeetChatChanges(
  username: string,
  options: {
    reset?: boolean;
    /** A snapshot calls this after each stored channel page that more pages follow. */
    onChannelPage?: () => Promise<void>;
  } = {},
): Promise<MeetChatPullResult> {
  const jmap = await meetChatJmap();
  const { client, accountId } = jmap;
  const stored = options.reset ? null : await readAccountCursor(username);
  if (!stored) return snapshot(username, jmap, options.onChannelPage);

  // Taken before the request: a pull that started before a mesh preview never drops it.
  const startedAt = Date.now();
  const unconfirmed = await unconfirmedByChannel(username);
  const unconfirmedIds = [...unconfirmed.values()].flat();
  // The previews are looked up in the same request: found means confirmed.
  const lookup = client.nextCallId();
  const extraCalls: JmapInvocation[] =
    unconfirmedIds.length > 0
      ? [["ChatMessage/get", { accountId, ids: unconfirmedIds }, lookup]]
      : [];
  for (const type of TYPES) client.setState(accountId, type, stored[type]);
  let round;
  try {
    round = await pullChangesRound({
      client,
      accountId,
      using: CHAT_USING,
      types: TYPES,
      extraCalls,
    });
  } catch (error) {
    for (const type of TYPES) client.setState(accountId, type, stored[type]);
    if (error instanceof JmapMethodError && error.errorType === "cannotCalculateChanges") {
      return snapshot(username, jmap, options.onChannelPage);
    }
    throw error;
  }

  let changed = false;
  let hold = false;
  const channels = round.get("ChatChannel");
  for (const row of (channels?.records ?? []) as WgwChatChannel[]) {
    await ingestRemoteChatChannel(username, row);
    changed = true;
  }
  const destroyedChannels = channels?.destroyed ?? [];
  for (const id of destroyedChannels) {
    await ingestRemoteChatChannelDestroyed(username, id);
    changed = true;
  }

  // Read after the channels: a new DM's UI id is known only once its row is in.
  const uiIdByChannel = await readUiChannelIdMap(username);
  const blocking = await listChatMessageIdsBlockingSyncToken(username);
  const messages = round.get("ChatMessage");
  const lookedUp = round.extra?.get(lookup);
  const found =
    lookedUp && lookedUp[0] !== "error"
      ? ((lookedUp[1] as { list?: WgwChatMessage[] }).list ?? [])
      : [];
  const listed = new Set<string>();
  const destroyed = new Set(messages?.destroyed ?? []);
  const rows = new Map<string, WgwChatMessage>();
  for (const row of [...((messages?.records ?? []) as WgwChatMessage[]), ...found]) {
    if (!destroyed.has(row.id)) rows.set(row.id, row);
  }
  for (const row of rows.values()) {
    listed.add(row.id);
    const result = await ingestRemoteChatMessage(username, chatMessageFromWire(row), uiIdByChannel);
    if (result === "skipped-pending") hold ||= blocking.has(row.id);
    else changed = true;
  }
  for (const id of destroyed) {
    const result = await ingestRemoteChatMessageDestroyed(username, id);
    if (result === "skipped-pending") hold ||= blocking.has(id);
    else changed = true;
  }

  // The lookup answered for every preview: one it did not find is not on the server.
  const complete =
    unconfirmedIds.length === 0 || (lookedUp !== undefined && lookedUp[0] !== "error");
  for (const uiChannelId of unconfirmed.keys()) {
    const dropped = await settleUnconfirmedChatMessages(username, uiChannelId, {
      startedAt,
      complete,
      listed,
      destroyed,
    });
    if (dropped > 0) changed = true;
  }

  if (hold) {
    // The skipped change comes back on the next pull, also for the push compare.
    for (const type of TYPES) client.setState(accountId, type, stored[type]);
  } else {
    await writeAccountCursor(username, {
      ChatChannel: client.getState(accountId, "ChatChannel") ?? stored.ChatChannel,
      ChatMessage: client.getState(accountId, "ChatMessage") ?? stored.ChatMessage,
    });
  }
  return { changed, usedFullResync: false, destroyedChannels };
}

/**
 * Every channel and the current states. The channels come one `ChatChannel/query`
 * page at a time (paging rule #3134), each stored as it arrives, so the sidebar shows
 * the first page while the rest load. The first page's request also reads the message
 * state, before any history, so a message posted while the histories load comes with
 * the next pull. A channel no page listed is gone.
 */
async function snapshot(
  username: string,
  jmap: MeetChatJmap,
  onChannelPage?: () => Promise<void>,
): Promise<MeetChatPullResult> {
  const { client, accountId } = jmap;
  const messagesCall = client.nextCallId();
  const remoteIds = new Set<string>();
  const walk = await walkQueryPages<WgwChatChannel>(
    client,
    chatChannelPageOptions(jmap),
    async (page) => {
      // A walk that starts again lists from scratch: only its ids count.
      if (page.position === 0) remoteIds.clear();
      for (const row of page.list) {
        remoteIds.add(row.id);
        await ingestRemoteChatChannel(username, row);
        // Changes before this state were never read: the history is listed again.
        await clearChatChannelBackfilled(username, row.id);
      }
      // The sidebar shows this page while the next loads; after the last, the caller does.
      if (page.position + page.ids.length < page.total) {
        await onChannelPage?.().catch(() => undefined);
      }
    },
    [["ChatMessage/get", { accountId, ids: [] }, messagesCall]],
  );
  const messages = answerOf<{ state: string }>(walk.first, messagesCall, "ChatMessage/get");

  const destroyedChannels: string[] = [];
  for (const cached of await listCachedChatChannels(username)) {
    if (remoteIds.has(cached.id)) continue;
    await ingestRemoteChatChannelDestroyed(username, cached.id);
    destroyedChannels.push(cached.id);
  }
  const cursor: AccountCursor = { ChatChannel: walk.state, ChatMessage: messages.state };
  await writeAccountCursor(username, cursor);
  for (const type of TYPES) client.setState(accountId, type, cursor[type]);
  return { changed: true, usedFullResync: true, destroyedChannels };
}

type HistoryWalk = {
  channelId: string;
  uiChannelId: string;
  /** All history (`full` mode, or a channel the user has open or opened before). */
  whole: boolean;
  window: number;
  /** Ids the server reported for the channel, once the first window answered. */
  total: number | null;
  /** Position where the last window started; 0 once the oldest message was read. */
  start: number | null;
  /** The oldest id read so far in this pass; the next window overlaps it. */
  oldest: string | null;
  pages: number;
  rows: Map<string, WgwChatMessage>;
  /** The channel's cached ids when its walk started: only those can be gone. */
  cachedBefore: string[] | null;
  startedAt: number;
};

/**
 * List the history of these channels, the opened one first, batched into as few
 * requests as the server allows. A channel that fails does not stop the others;
 * the first error is rethrown once all had their turn.
 */
export async function pullChatHistories(
  username: string,
  channelIds: readonly string[],
  order: ChatHistoryOrder = {},
): Promise<ChatHistoryResult> {
  if (channelIds.length === 0) return { changed: false };
  const jmap = await meetChatJmap();
  const { client, accountId } = jmap;
  const scope = syncScope("chat");
  const lean = scope.mode === "lean";
  const opened = lean ? await readOpenedItemIds(username, "chat") : null;
  const uiIdByChannel = await readUiChannelIdMap(username);
  const maxGet = maxObjectsInGet(client.session);
  const perRequest = Math.max(1, Math.floor(maxCallsInRequest(jmap) / 2));
  const onScreen = order.opened?.() ?? null;

  const walks: HistoryWalk[] = channelIds.map((channelId) => {
    const uiChannelId = uiIdByChannel.get(channelId) ?? channelId;
    const whole =
      opened === null ||
      scope.recentCount === null ||
      opened.has(channelId) ||
      opened.has(uiChannelId) ||
      onScreen === channelId ||
      onScreen === uiChannelId;
    return {
      channelId,
      uiChannelId,
      whole,
      window: whole
        ? Math.max(2, maxGet)
        : Math.max(1, Math.min(scope.recentCount ?? maxGet, maxGet)),
      total: null,
      start: null,
      oldest: null,
      pages: 0,
      rows: new Map(),
      cachedBefore: null,
      startedAt: 0,
    };
  });

  let changed = false;
  let failure: { error: unknown } | null = null;
  let left = [...walks];
  while (left.length > 0) {
    // The channel on screen now goes first.
    const now = order.opened?.() ?? null;
    left.sort(
      (a, b) =>
        Number(b.channelId === now || b.uiChannelId === now) -
        Number(a.channelId === now || a.uiChannelId === now),
    );
    const batch = left.slice(0, perRequest);
    const calls: JmapInvocation[] = [];
    const callIds = new Map<HistoryWalk, { query: string; get: string; position: number }>();
    for (const walk of batch) {
      if (walk.cachedBefore === null) {
        walk.startedAt = Date.now();
        walk.cachedBefore = await listCachedChatMessageIdsForChannel(username, walk.uiChannelId);
      }
      const query = client.nextCallId();
      const get = client.nextCallId();

      // The first window counts from the newest end; later ones end at the position
      // of the oldest id so far and re-read it, to notice older positions that moved.
      const [position, limit] =
        walk.start === null || walk.oldest === null
          ? [-walk.window, walk.window]
          : windowBefore(walk.start, walk.window);
      callIds.set(walk, { query, get, position });
      calls.push(
        [
          "ChatMessage/query",
          { accountId, filter: { inChannel: walk.channelId }, position, limit },
          query,
        ],
        [
          "ChatMessage/get",
          { accountId, "#ids": { resultOf: query, name: "ChatMessage/query", path: "/ids" } },
          get,
        ],
      );
    }

    let response: JmapResponse;
    try {
      response = await client.request(calls, CHAT_USING);
    } catch (error) {
      // The request failed as a whole: every channel of the batch keeps its history unread.
      failure ??= { error };
      left = left.filter((walk) => !batch.includes(walk));
      continue;
    }

    for (const walk of batch) {
      const ids = callIds.get(walk)!;
      try {
        const query = answerOf<{ ids: string[]; total?: number }>(
          response,
          ids.query,
          "ChatMessage/query",
        );
        const got = answerOf<{ list: WgwChatMessage[] }>(response, ids.get, "ChatMessage/get");
        for (const row of got.list) walk.rows.set(row.id, row);
        walk.total = query.total ?? query.ids.length;
        walk.pages += 1;
        const overlapped = walk.oldest !== null;
        if (overlapped && query.ids[query.ids.length - 1] !== walk.oldest) {
          // A message went away mid-walk and the positions moved: start again
          // from the newest end, keeping the rows already read.
          walk.start = null;
          walk.oldest = null;
          walk.total = null;
          if (walk.pages < MAX_HISTORY_PAGES) continue;
        } else {
          // Appends and deletes of newer ids leave this position alone.
          walk.start = overlapped ? ids.position : Math.max(0, walk.total - query.ids.length);
          walk.oldest = query.ids[0] ?? walk.oldest;
        }
        const more =
          walk.whole && walk.start !== null && walk.start > 0 && walk.pages < MAX_HISTORY_PAGES;
        if (more) continue;
        left = left.filter((other) => other !== walk);
        const wrote = await settleHistory(username, walk, uiIdByChannel);
        changed ||= wrote;
        await order.onChannel?.(walk.channelId, wrote);
      } catch (error) {
        failure ??= { error };
        left = left.filter((other) => other !== walk);
      }
    }
  }
  if (failure) throw failure.error;
  return { changed };
}

/**
 * Positive window ending at the oldest id already read, which sits at position
 * `end`: it is asked again so the caller can tell the positions held.
 */
function windowBefore(end: number, window: number): [number, number] {
  const position = Math.max(0, end - (window - 1));
  return [position, end - position + 1];
}

/**
 * Store one channel's listed history: upsert every row, remove the cached
 * messages the server no longer has, and judge the unconfirmed previews. A walk
 * that stopped at the lean window keeps the cached messages older than it read.
 */
async function settleHistory(
  username: string,
  walk: HistoryWalk,
  uiIdByChannel: ReadonlyMap<string, string>,
): Promise<boolean> {
  let changed = false;
  for (const row of walk.rows.values()) {
    if (
      (await ingestRemoteChatMessage(username, chatMessageFromWire(row), uiIdByChannel)) ===
      "upserted"
    ) {
      changed = true;
    }
  }
  const truncated = walk.start === null || walk.start > 0;
  const oldestListed = [...walk.rows.keys()].reduce<string | null>(
    (min, id) => (min === null || id < min ? id : min),
    null,
  );
  const kept = await readChatProtectedMessageIds(username);
  // Previews are judged below, by the rule that also looks at when they came.
  const unconfirmed = new Set(await listUnconfirmedChatMessageIds(username, walk.uiChannelId));
  for (const id of walk.cachedBefore ?? []) {
    if (walk.rows.has(id) || kept.has(id) || unconfirmed.has(id)) continue;
    if (truncated && (oldestListed === null || id < oldestListed)) continue;
    await ingestRemoteChatMessageDestroyed(username, id);
    changed = true;
  }
  const dropped = await settleUnconfirmedChatMessages(username, walk.uiChannelId, {
    startedAt: walk.startedAt,
    complete: !truncated,
    listed: new Set(walk.rows.keys()),
    destroyed: new Set(),
  });
  await markChatChannelBackfilled(username, walk.channelId);
  // Only the lean window is remembered: opening the channel reads the rest.
  await setChatChannelHistoryCapped(username, walk.channelId, truncated && !walk.whole);
  return changed || dropped > 0;
}
