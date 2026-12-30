import { withInboundSyncLock } from "@/lib/offline/core/connectivity-sync-runner";
import { readOpenedItemIds } from "@/lib/offline/core/opened-items";
import { syncPassAllowed, syncScope } from "@/lib/offline/core/lean-sync";
import { MEET_CHAT_DOMAIN } from "@/lib/offline/meet-chat/meet-chat-schema";
import {
  pullChatHistories,
  pullMeetChatChanges,
  type ChatHistoryOrder,
  type MeetChatPullResult,
} from "@/lib/offline/meet-chat/meet-chat-jmap-pull";
import {
  isChatChannelBackfilled,
  isChatChannelHistoryCapped,
  listCachedChatChannels,
  readUiChannelIdMap,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";

export type { ChatHistoryOrder } from "@/lib/offline/meet-chat/meet-chat-jmap-pull";

export type MeetChatInboundSyncResult = {
  changed: boolean;
  usedFullResync: boolean;
};

const NOTHING: MeetChatInboundSyncResult = { changed: false, usedFullResync: false };

/**
 * Cached channels whose history this device has not pulled yet: never backfilled, or
 * stopped at the lean window and opened since (an unopened one keeps its recent page).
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

async function pullWithHistory(
  username: string,
  options: { onChannels?: () => Promise<void>; reset?: boolean } & ChatHistoryOrder,
): Promise<MeetChatInboundSyncResult & Pick<MeetChatPullResult, "destroyedChannels">> {
  const pulled = await pullMeetChatChanges(username, {
    reset: options.reset,
    ...(options.onChannels ? { onChannelPage: options.onChannels } : {}),
  });
  await options.onChannels?.().catch(() => undefined);
  const missing = await listChatChannelsMissingHistory(username, options.opened?.() ?? null);
  const history = await pullChatHistories(username, missing, options);
  return {
    changed: pulled.changed || history.changed,
    usedFullResync: pulled.usedFullResync,
    destroyedChannels: pulled.destroyedChannels,
  };
}

/**
 * Chat inbound over JMAP (#3218): opening Meet, reconnecting and a manual refresh.
 * One request reads what changed since the stored cursor, for every channel; then
 * the channels without history yet are listed, batched (`meet-chat-jmap-pull.ts`).
 *
 * `onChannels` runs once the channel list is in the cache, before any history:
 * a first visit must not show an empty sidebar until every history is in (#2824).
 * A first visit with more than one channel page also runs it after each page but
 * the last, so the sidebar fills from the first page.
 */
export function syncMeetChatInbound(
  username: string,
  options: { onChannels?: () => Promise<void> } & ChatHistoryOrder = {},
): Promise<MeetChatInboundSyncResult> {
  if (!username) return Promise.resolve(NOTHING);
  if (!syncPassAllowed(syncScope("chat"))) return Promise.resolve(NOTHING);
  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, async () => {
    const { changed, usedFullResync } = await pullWithHistory(username, options);
    return { changed, usedFullResync };
  });
}

/**
 * The live round (push wake, backup poll): the same pull, then the history of a
 * channel that just appeared. `reset` lists everything again (the cache was wiped).
 */
export function syncMeetChatLiveRound(
  username: string,
  options: { reset?: boolean } = {},
): Promise<MeetChatInboundSyncResult & Pick<MeetChatPullResult, "destroyedChannels">> {
  if (!syncPassAllowed(syncScope("chat"))) {
    return Promise.resolve({ ...NOTHING, destroyedChannels: [] });
  }
  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, () => pullWithHistory(username, options));
}

/**
 * Bring one channel up to date: with one account cursor that is the account pull
 * (one request), plus the channel's history when the device has none yet. Kept
 * for the unconfirmed-preview fallback, which asks per channel.
 */
export function syncChatChannelMessages(
  username: string,
  channelId: string,
): Promise<MeetChatInboundSyncResult> {
  if (!syncPassAllowed(syncScope("chat"))) return Promise.resolve(NOTHING);
  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, async () => {
    const pulled = await pullMeetChatChanges(username);
    const history = (await isChatChannelBackfilled(username, channelId))
      ? { changed: false }
      : await pullChatHistories(username, [channelId]);
    return {
      changed: pulled.changed || history.changed,
      usedFullResync: pulled.usedFullResync,
    };
  });
}

/** First pull of a channel shared or created elsewhere. */
export async function backfillChatChannelHistory(
  username: string,
  channelId: string,
): Promise<void> {
  if (!syncPassAllowed(syncScope("chat"))) return;
  await withInboundSyncLock(MEET_CHAT_DOMAIN, username, () =>
    pullChatHistories(username, [channelId]),
  );
}

/**
 * Pull the history of every cached channel that has none yet: a first backfill
 * that failed (a 503, a dropped connection) would otherwise leave the channel
 * empty until a reload. The first error is rethrown once every channel had its
 * turn, so the caller retries.
 */
export async function catchUpMissingChatHistory(
  username: string,
  order: ChatHistoryOrder = {},
): Promise<MeetChatInboundSyncResult> {
  if (!syncPassAllowed(syncScope("chat"))) return NOTHING;
  return withInboundSyncLock(MEET_CHAT_DOMAIN, username, async () => {
    const missing = await listChatChannelsMissingHistory(username, order.opened?.() ?? null);
    const { changed } = await pullChatHistories(username, missing, order);
    return { changed, usedFullResync: false };
  });
}
