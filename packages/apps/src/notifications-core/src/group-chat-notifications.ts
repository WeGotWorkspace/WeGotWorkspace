import type { NotificationInboxItem } from "@/lib/models/notifications-types";

/** One row for a run of chat messages in the same channel or DM: the latest, and how many came with it. */
export type NotificationGroup = {
  /** The row to show: the latest message of the group (or the single notification itself). */
  item: NotificationInboxItem;
  /** Messages beyond the shown one; 0 for a row that is not a group. */
  more: number;
  /** Every notification the row stands for: marking the row read marks all of them. */
  ids: readonly string[];
};

function chatKey(item: NotificationInboxItem): string | null {
  if (item.domain !== "chat") return null;
  const uri = item.data?.channelUri;
  return typeof uri === "string" && uri !== "" ? uri : null;
}

/**
 * Collapses chat notifications of one channel or DM into a single group, so a busy channel reads
 * as one row ("+ 8 more") instead of nine. Order follows each group's latest message; anything
 * that is not a chat message stays a group of one. Shared by the bell, Activity and Overview.
 * Pass unread rows: a read message in the middle of a group would otherwise be counted.
 */
export function groupChatNotifications(
  items: readonly NotificationInboxItem[],
): NotificationGroup[] {
  const groups: NotificationGroup[] = [];
  const byChannel = new Map<string, { group: NotificationGroup; latest: number }>();
  for (const item of items) {
    const key = chatKey(item);
    if (key == null) {
      groups.push({ item, more: 0, ids: [item.id] });
      continue;
    }
    const at = Date.parse(item.createdAt ?? "") || 0;
    const seen = byChannel.get(key);
    if (!seen) {
      const group: NotificationGroup = { item, more: 0, ids: [item.id] };
      byChannel.set(key, { group, latest: at });
      groups.push(group);
      continue;
    }
    seen.group.ids = [...seen.group.ids, item.id];
    seen.group.more += 1;
    if (at > seen.latest) {
      seen.latest = at;
      seen.group.item = item;
    }
  }
  return groups;
}
