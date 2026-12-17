import {
  chatMessageFromWire,
  getChatChannel,
  isMeetChatCannotCalculateChanges,
  isMeetChatGone,
  listChatChannelChanges,
  listChatChannels,
  listChatMessageChanges,
  listChatMessages,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";
import { withInboundSyncLock } from "@/lib/offline/core/connectivity-sync-runner";
import { readOpenedItemIds } from "@/lib/offline/core/opened-items";
import { syncPassAllowed, syncScope } from "@/lib/offline/core/lean-sync";
import {
  runScopedInbound,
  type ScopeChanges,
  type ScopedInboundBinding,
} from "@/lib/offline/core/inbound-sync";
import { MEET_CHAT_DOMAIN } from "@/lib/offline/meet-chat/meet-chat-schema";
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
  isChatChannelBackfilled,
  isChatChannelHistoryCapped,
  listCachedChatChannels,
  listCachedChatMessageIdsForChannel,
  markChatChannelBackfilled,
  MEET_CHAT_CHANNELS_TOKEN_SCOPE,
  readChatChannelMessageCursor,
  readMeetChatSyncToken,
  readUiChannelIdMap,
  setChatChannelHistoryCapped,
  writeChatChannelMessageCursor,
  writeMeetChatSyncToken,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";

const PAGE_SIZE = 200;
/** Safety cap on paging loops (history, changes drain) inside one sync pass. */
const MAX_PAGES = 500;

export type MeetChatInboundSyncResult = {
  changed: boolean;
  usedFullResync: boolean;
};

type CachedChatMessage = { id: string; scope: string };

/**
 * How many history pages a channel's backfill reads. All of them in `full`, and for the
 * channel the user has open; in `lean` the pages that hold the recent window (#2642).
 */
function historyPageLimit(foreground: boolean): number {
  const scope = syncScope("chat");
  if (scope.mode !== "lean" || foreground || scope.recentCount === null) return MAX_PAGES;
  return Math.max(1, Math.ceil(scope.recentCount / PAGE_SIZE));
}

/**
 * Every message of a channel, newest page first, paged with the `before` ULID cursor.
 * `truncated` is true when the page cap stopped the walk with older pages left.
 */
async function listWholeChannel(
  channelId: string,
  maxPages: number = MAX_PAGES,
): Promise<{ rows: WgwChatMessage[]; truncated: boolean }> {
  const rows: WgwChatMessage[] = [];
  let before: string | undefined;
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const result = await listChatMessages(channelId, {
      ...(before ? { before } : {}),
      limit: PAGE_SIZE,
    });
    rows.push(...result.list);
    if (!result.hasMore || result.list.length === 0) break;
    if (page === maxPages - 1) truncated = true;
    // Pages are ascending by ULID; the oldest id keys the next older window.
    before = result.list.reduce((min, row) => (row.id < min ? row.id : min), result.list[0]!.id);
  }
  return { rows, truncated };
}

/** Messages newer than `since`, oldest page first. */
async function listSinceCursor(channelId: string, since: string): Promise<WgwChatMessage[]> {
  const rows: WgwChatMessage[] = [];
  let cursor = since;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await listChatMessages(channelId, { since: cursor, limit: PAGE_SIZE });
    rows.push(...result.list);
    if (!result.hasMore || result.list.length === 0) break;
    cursor = result.list.reduce((max, row) => (row.id > max ? row.id : max), cursor);
  }
  return rows;
}

/**
 * What one channel pull saw, for judging unconfirmed mesh previews (#2589).
 * `complete` stays false until every `/changes` page was drained or a full
 * list was read: a pull that stopped at the page cap gives no verdict.
 */
type PullVerdict = { complete: boolean; listed: Set<string>; destroyed: Set<string> };

/** Drain a channel's `/changes` pages into one delta; `complete` is false at the page cap. */
async function drainMessageChanges(
  channelId: string,
  since: string,
  foreground: boolean,
): Promise<ScopeChanges & { complete: boolean }> {
  const created = new Set<string>();
  const updated = new Set<string>();
  const destroyed = new Set<string>();
  let state = since;
  let complete = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const delta = await listChatMessageChanges(channelId, state, { foreground });
    for (const id of delta.created) created.add(id);
    for (const id of delta.updated) updated.add(id);
    for (const id of delta.destroyed) destroyed.add(id);
    state = delta.newState;
    if (!delta.hasMoreChanges) {
      complete = true;
      break;
    }
  }
  return {
    created: [...created],
    updated: [...updated],
    destroyed: [...destroyed],
    newState: state,
    complete,
  };
}

/**
 * One channel's messages bound to the shared inbound engine. The REST surface
 * has no message-by-id GET, so `changes` reads the rows it names up front:
 * new messages page from the `since` cursor (the highest ULID ingested), and
 * an edit, or a message the cursor cannot reach (a ULID minted offline by a
 * peer before the cursor), re-lists the channel. `fetch` answers from those
 * rows; an id they lack is gone.
 */
function chatMessagesBinding(
  username: string,
  channelId: string,
  uiChannelId: string,
  uiIdByChannel: ReadonlyMap<string, string>,
  verdict: PullVerdict,
  foreground: boolean,
  /** The user has this channel open or opened it before: `lean` keeps its whole history. */
  wholeHistory: boolean,
): ScopedInboundBinding<WgwChatMessage, CachedChatMessage> {
  const rows = new Map<string, WgwChatMessage>();
  /** The last full list stopped at the lean page cap: older messages exist and are not cached. */
  let truncated = false;
  /** Oldest id the capped list read; cached messages older than it are kept, not removed. */
  let oldestListed: string | null = null;
  let listed = false;
  /** A capped `/changes` re-list left an id it did not read: its edit is not applied yet. */
  let droppedByCap = false;
  const remember = (list: readonly WgwChatMessage[]) => {
    for (const row of list) rows.set(row.id, row);
  };

  return {
    readToken: async (scope) => {
      // A channel backfilled to the lean page cap has a token but not its history:
      // once it is open, no token sends the pull through a whole-history list.
      if (wholeHistory && (await isChatChannelHistoryCapped(username, scope))) return null;
      return readMeetChatSyncToken(username, scope);
    },
    writeToken: async (scope, token) => {
      // The cursor is the newest row this run saw. A re-list can show rows the
      // delta did not name and that were not ingested; a later run that misses
      // one on `since` re-lists the channel, so it is picked up then.
      const newest = [...rows.keys()].reduce<string | null>(
        (max, id) => (max === null || id > max ? id : max),
        null,
      );
      if (newest) await writeChatChannelMessageCursor(username, scope, newest);
      await writeMeetChatSyncToken(username, scope, token);
      // A list is the first backfill, capped or not. Only the lean cap is remembered, apart,
      // so opening the channel reads the rest; a `changes` pull leaves both marks as they are.
      if (listed) {
        await markChatChannelBackfilled(username, scope);
        await setChatChannelHistoryCapped(
          username,
          scope,
          truncated && historyPageLimit(wholeHistory) < MAX_PAGES,
        );
      } else if (droppedByCap) {
        // The token moved past an id the capped re-list did not read: opening the
        // channel must list it whole to apply that edit.
        await setChatChannelHistoryCapped(username, scope, true);
      }
    },
    changes: async (scope, since) => {
      const { complete, ...drained } = await drainMessageChanges(scope, since, foreground);
      let delta: ScopeChanges = drained;
      const named = [...delta.created, ...delta.updated];
      const missing = () => named.filter((id) => !rows.has(id));
      const cursor = await readChatChannelMessageCursor(username, scope);
      // A mesh preview not yet confirmed needs the cursor-based list too: the
      // verdict is "neither /changes nor the list since the cursor has it".
      const unconfirmed = complete
        ? await listUnconfirmedChatMessageIds(username, uiChannelId)
        : [];
      let sinceCursorListed = false;
      let listCapped = false;
      if (delta.updated.length === 0 && delta.created.length > 0 && cursor) {
        remember(await listSinceCursor(scope, cursor));
        sinceCursorListed = true;
      } else if (unconfirmed.length > 0) {
        if (cursor) remember(await listSinceCursor(scope, cursor));
        else {
          const result = await listWholeChannel(scope, historyPageLimit(wholeHistory));
          remember(result.rows);
          listCapped ||= result.truncated;
        }
        sinceCursorListed = true;
      }
      if (missing().length > 0) {
        const result = await listWholeChannel(scope, historyPageLimit(wholeHistory));
        remember(result.rows);
        listCapped ||= result.truncated;
      }
      // A capped walk does not prove an unread message is gone: its cached row stays.
      if (listCapped) {
        droppedByCap =
          delta.created.some((id) => !rows.has(id)) || delta.updated.some((id) => !rows.has(id));
        delta = {
          ...delta,
          created: delta.created.filter((id) => rows.has(id)),
          updated: delta.updated.filter((id) => rows.has(id)),
        };
      }
      // The server has an unconfirmed id the delta did not name: take its row.
      const extra = sinceCursorListed
        ? unconfirmed.filter((id) => rows.has(id) && !named.includes(id))
        : [];
      if (extra.length > 0) delta = { ...delta, updated: [...delta.updated, ...extra] };
      verdict.complete = complete;
      for (const id of [...delta.created, ...delta.updated]) verdict.listed.add(id);
      for (const id of delta.destroyed) verdict.destroyed.add(id);
      return delta;
    },
    isCannotCalculateChanges: isMeetChatCannotCalculateChanges,
    list: async (scope) => {
      const result = await listWholeChannel(scope, historyPageLimit(wholeHistory));
      const list = result.rows;
      remember(list);
      listed = true;
      truncated = result.truncated;
      oldestListed = list.reduce<string | null>(
        (min, row) => (min === null || row.id < min ? row.id : min),
        null,
      );
      // A capped list is not a snapshot: it gives no verdict on what it did not reach.
      verdict.complete = !truncated;
      for (const row of list) verdict.listed.add(row.id);
      return list;
    },
    currentState: async (scope) =>
      (await listChatMessageChanges(scope, null, { foreground })).newState,
    // A message posted while the history pages load must not fall behind the token.
    readStateBeforeList: true,
    rowId: (row) => row.id,
    fetch: async (id) => rows.get(id) ?? null,
    readCached: async () => {
      // DM messages cache under the virtual `dm:{peer}` id: read that one,
      // and report them under this channel's REST id, the engine's scope.
      const ids = await listCachedChatMessageIdsForChannel(username, uiChannelId);
      const kept = await readChatProtectedMessageIds(username);
      return {
        items: ids.map((id) => ({ id, scope: channelId })),
        keep: (item) =>
          kept.has(item.id) || (truncated && (oldestListed === null || item.id < oldestListed)),
      };
    },
    scopeGone: {
      matches: isMeetChatGone,
      apply: (scope) => ingestRemoteChatChannelDestroyed(username, scope).then(() => {}),
    },
    createApplier: async () => ({
      ingest: (row) => ingestRemoteChatMessage(username, chatMessageFromWire(row), uiIdByChannel),
      ingestDestroyed: (id) => ingestRemoteChatMessageDestroyed(username, id),
      blocksToken: await listChatMessageIdsBlockingSyncToken(username),
    }),
  };
}

/**
 * Pull one channel's messages through the shared engine: changes since its
 * token, or, with no token yet, its whole history (the first backfill: the
 * spec keeps the whole timeline offline).
 */
export function syncChatChannelMessages(
  username: string,
  channelId: string,
  options: { foreground?: boolean } = {},
): Promise<MeetChatInboundSyncResult> {
  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, () =>
    pullChatChannelMessages(username, channelId, options),
  );
}

async function pullChatChannelMessages(
  username: string,
  channelId: string,
  options: { foreground?: boolean } = {},
): Promise<MeetChatInboundSyncResult> {
  // `off` stores nothing: no request, and no token that would claim a pull happened.
  if (!syncPassAllowed(syncScope("chat"))) return { changed: false, usedFullResync: false };
  const uiIdByChannel = await readUiChannelIdMap(username);
  const uiChannelId = uiIdByChannel.get(channelId) ?? channelId;
  // Taken before the first request: a pull that started before a mesh preview
  // never causes a drop (it may have missed the message).
  const startedAt = Date.now();
  const opened =
    syncScope("chat").mode === "lean" ? await readOpenedItemIds(username, "chat") : null;
  // Only `lean` keeps a recent window: every other mode reads the whole history.
  const wholeHistory =
    opened === null ||
    options.foreground === true ||
    opened.has(channelId) ||
    opened.has(uiChannelId);
  const verdict: PullVerdict = { complete: false, listed: new Set(), destroyed: new Set() };
  const result = await runScopedInbound(
    [channelId],
    chatMessagesBinding(
      username,
      channelId,
      uiChannelId,
      uiIdByChannel,
      verdict,
      options.foreground === true,
      wholeHistory,
    ),
  );
  const dropped = await settleUnconfirmedChatMessages(username, uiChannelId, {
    startedAt,
    ...verdict,
  });
  return dropped > 0 ? { ...result, changed: true } : result;
}

/** First pull of a channel shared or created elsewhere (live inbound). */
export async function backfillChatChannelHistory(
  username: string,
  channelId: string,
): Promise<void> {
  await syncChatChannelMessages(username, channelId);
}

/**
 * Cached channels whose history this device has not pulled yet: never backfilled, or
 * stopped at the lean page cap and opened since (an unopened one keeps its recent page).
 */
export async function listChatChannelsMissingHistory(
  username: string,
  /** The channel on screen: it counts as opened before its mark is written. */
  onScreen: string | null = null,
): Promise<string[]> {
  const missing: string[] = [];
  const lean = syncScope("chat").mode === "lean";
  const opened = lean ? await readOpenedItemIds(username, "chat") : null;
  const uiIdByChannel = await readUiChannelIdMap(username);
  for (const channel of await listCachedChatChannels(username)) {
    if (
      !(await isChatChannelBackfilled(username, channel.id)) ||
      ((await isChatChannelHistoryCapped(username, channel.id)) &&
        (opened === null ||
          opened.has(channel.id) ||
          opened.has(uiIdByChannel.get(channel.id) ?? channel.id) ||
          (onScreen !== null &&
            (onScreen === channel.id || onScreen === uiIdByChannel.get(channel.id)))))
    ) {
      missing.push(channel.id);
    }
  }
  return missing;
}

/**
 * Pull the history of every cached channel that has none yet: a first backfill
 * that failed (a 503, a dropped connection) would otherwise leave the channel
 * empty until a reload. Each channel gets its turn; the first error is rethrown
 * once all had one, so the caller retries.
 */
export async function catchUpMissingChatHistory(
  username: string,
  order: ChatHistoryOrder = {},
): Promise<MeetChatInboundSyncResult> {
  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, async () =>
    pullChannelsInOrder(
      username,
      await listChatChannelsMissingHistory(username, order.opened?.() ?? null),
      order,
    ),
  );
}

/**
 * Which channel's history goes first, and what runs after each one (#2827).
 * `opened` is read again before every channel, so a channel opened while a
 * walk runs is next; it may be a UI id (`dm:{peer}`) or a REST id.
 */
export type ChatHistoryOrder = {
  opened?: () => string | null;
  /** `changed`: the channel's pull wrote something to the cache. */
  onChannel?: (channelId: string, changed: boolean) => Promise<void>;
};

/**
 * Pull these channels one by one, the opened one first and in the foreground
 * class; the rest stay background reads. A channel that fails does not stop the
 * others; the first error is rethrown once all had their turn.
 */
async function pullChannelsInOrder(
  username: string,
  channelIds: readonly string[],
  order: ChatHistoryOrder,
): Promise<MeetChatInboundSyncResult> {
  const uiIdByChannel = order.opened ? await readUiChannelIdMap(username) : new Map();
  const isOpened = (channelId: string, opened: string | null) =>
    opened !== null && (channelId === opened || uiIdByChannel.get(channelId) === opened);
  const left = [...channelIds];
  let changed = false;
  let usedFullResync = false;
  let failure: { error: unknown } | null = null;
  while (left.length > 0) {
    const opened = order.opened?.() ?? null;
    const at = Math.max(
      0,
      left.findIndex((channelId) => isOpened(channelId, opened)),
    );
    const [channelId] = left.splice(at, 1) as [string];
    try {
      const result = await pullChatChannelMessages(username, channelId, {
        foreground: isOpened(channelId, opened),
      });
      changed = changed || result.changed;
      usedFullResync = usedFullResync || result.usedFullResync;
      await order.onChannel?.(channelId, result.changed);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
  return { changed, usedFullResync };
}

async function syncChannels(username: string): Promise<MeetChatInboundSyncResult> {
  const since = await readMeetChatSyncToken(username, MEET_CHAT_CHANNELS_TOKEN_SCOPE);
  let changed = false;
  try {
    const delta = await listChatChannelChanges(since);
    for (const id of [...delta.created, ...delta.updated]) {
      if (delta.destroyed.includes(id)) continue;
      try {
        await ingestRemoteChatChannel(username, await getChatChannel(id));
        changed = true;
      } catch (error) {
        if (!isMeetChatGone(error)) throw error;
        await ingestRemoteChatChannelDestroyed(username, id);
        changed = true;
      }
    }
    for (const id of delta.destroyed) {
      await ingestRemoteChatChannelDestroyed(username, id);
      changed = true;
    }
    await writeMeetChatSyncToken(username, MEET_CHAT_CHANNELS_TOKEN_SCOPE, delta.newState);
    return { changed, usedFullResync: false };
  } catch (error) {
    if (!isMeetChatCannotCalculateChanges(error)) throw error;
    const remote = await listChatChannels();
    const remoteIds = new Set(remote.map((row) => row.id));
    for (const row of remote) {
      await ingestRemoteChatChannel(username, row);
    }
    for (const cached of await listCachedChatChannels(username)) {
      if (remoteIds.has(cached.id)) continue;
      await ingestRemoteChatChannelDestroyed(username, cached.id);
    }
    const primed = await listChatChannelChanges(null);
    await writeMeetChatSyncToken(username, MEET_CHAT_CHANNELS_TOKEN_SCOPE, primed.newState);
    return { changed: true, usedFullResync: true };
  }
}

/**
 * REST changes-feed inbound (reconnect, manual refresh, first backfill). The
 * live poll uses `POST /jmap` via `JmapChatAdapter`. Channels first, then each
 * cached channel's messages through the shared engine. A channel whose pull
 * fails keeps its token and the next channels still run; the first error is
 * rethrown once every channel had its turn.
 *
 * `onChannels` runs once the channel list is in the cache, before any history:
 * the message reads are paced background requests (one per channel, each may
 * wait in the request governor), and a first visit must not show an empty
 * sidebar until all of them are through (#2824).
 */
export async function syncMeetChatInboundFromRest(
  username: string,
  options: { onChannels?: () => Promise<void> } & ChatHistoryOrder = {},
): Promise<MeetChatInboundSyncResult> {
  if (!username) return { changed: false, usedFullResync: false };

  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, async () => {
    const channels = await syncChannels(username);
    await options.onChannels?.().catch(() => undefined);
    const cached = (await listCachedChatChannels(username)).map((channel) => channel.id);
    const history = await pullChannelsInOrder(username, cached, options);
    return {
      changed: channels.changed || history.changed,
      usedFullResync: channels.usedFullResync || history.usedFullResync,
    };
  });
}
