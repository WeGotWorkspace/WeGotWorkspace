import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import type { WakeTarget } from "@/lib/live/wake/wake-rooms";
import { collectionWakeTargets, type WakeCollectionScope } from "@/lib/live/wake/wake-targets";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { readOfflineMeetChatUsername } from "@/lib/offline/core/offline-session";
import { meetChatChannelsTable, meetChatMessagesTable } from "./meet-chat-schema";

/**
 * Chat rooms (#2983): a Team channel wakes its Team room, a Project channel its Project room
 * and Team room. A DM wakes no room: its two people get the named wake from the server's
 * `X-Wgw-Notified` (#1662).
 */
export function chatChannelWakeTargets(
  channel: (WakeCollectionScope & { kind?: string | null }) | null | undefined,
): WakeTarget[] {
  if (!channel || channel.kind === "dm") return [];
  return collectionWakeTargets({
    scope: channel.scope,
    groupSlug: channel.groupSlug,
    projectId: channel.projectId,
  });
}

function chatDb() {
  const username = readOfflineMeetChatUsername();
  return username
    ? offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat")
    : null;
}

/** The cached channel's rooms (channels are cached in wire shape). Never throws. */
export async function cachedChatChannelWakeTargets(
  channelId: string | null | undefined,
): Promise<WakeTarget[]> {
  try {
    const db = chatDb();
    if (!db || !channelId) return [];
    const row = await meetChatChannelsTable(db).get(channelId);
    return row ? chatChannelWakeTargets(JSON.parse(row.data) as WakeCollectionScope) : [];
  } catch {
    return [];
  }
}

/** The channel of a cached message, read before a delete. Never throws. */
export async function cachedChatMessageChannelId(messageId: string): Promise<string | null> {
  try {
    const db = chatDb();
    if (!db) return null;
    return (await meetChatMessagesTable(db).get(messageId))?.channelId ?? null;
  } catch {
    return null;
  }
}

/** Fire-and-forget: wake the rooms of a channel after a write to it. */
export function wakeAfterChatWrite(channelId: Promise<string | null> | string | null): void {
  void Promise.resolve(channelId)
    .then((id) => cachedChatChannelWakeTargets(id))
    .then((targets) => wakeAfterWrite(targets));
}
