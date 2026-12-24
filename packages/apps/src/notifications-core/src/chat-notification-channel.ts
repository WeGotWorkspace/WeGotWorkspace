import type { MeetChannel } from "@/lib/models/meet-types";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function isChatDirectMessage(item: NotificationInboxItem): boolean {
  if (item.domain !== "chat") return false;
  const data = item.data ?? {};
  return (
    data.isDm === true ||
    str(data.channelKind) === "dm" ||
    str(data.channelUri).startsWith("chat-dm-")
  );
}

/**
 * The Meet channel a chat notification came from, as far as the notification knows it, so the
 * row can wear the same mark as the channel's Meet sidebar row (`MeetChannelKindIcon`). A Team's
 * channels are the group-scoped ones; null for anything that is not a channel message.
 */
export function chatNotificationChannel(item: NotificationInboxItem): MeetChannel | null {
  if (item.domain !== "chat" || isChatDirectMessage(item)) return null;
  const data = item.data ?? {};
  const uri = str(data.channelUri);
  if (!uri) return null;
  return {
    id: uri,
    name: str(data.channelName),
    kind: str(data.channelKind) === "meeting" ? "meeting" : "channel",
    scope: str(data.channelScope) === "group" || item.groupSlug ? "group" : "personal",
    projectId: item.projectId ?? null,
  };
}
