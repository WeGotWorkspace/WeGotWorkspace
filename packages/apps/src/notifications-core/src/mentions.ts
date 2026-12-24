import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import { notificationInboxAppId } from "@/notifications-core/src/notification-inbox-row-meta";

/**
 * "Where was I mentioned" as data (#2591). A mention is an inbox row whose action is
 * `mentioned` (`docs`, `sheets`, `tasks`, and `chat`, which lives in Meet). There is no
 * second source: the rows arrive on the `Notification` doorbell the inbox already runs on.
 */
export const MENTION_APPS = ["docs", "sheets", "tasks", "meet"] as const;

export type MentionApp = (typeof MENTION_APPS)[number];

const MENTION_DOMAINS = new Set(["docs", "sheets", "tasks", "chat"]);

export type Mention = {
  /** The inbox row id. */
  id: string;
  app: MentionApp;
  /** Who mentioned you; null on rows that name nobody. */
  actor: string | null;
  /** What it is on: a file name, a task title, a channel; null when the row names none. */
  subject: string | null;
  /** The comment or message, cut short by the server; null when empty. */
  snippet: string | null;
  /** Plain-text line such as "Alice mentioned you on plan.md". */
  title: string;
  /** App path that opens it. */
  navigate: string;
  projectId: string | null;
  createdAt: string | null;
  unread: boolean;
};

export type MentionFilter = {
  /** Only this app's mentions. */
  app?: MentionApp;
  /** Only the unread ones. */
  unreadOnly?: boolean;
};

export function isMentionRow(item: Pick<NotificationInboxItem, "domain" | "action">): boolean {
  return item.action === "mentioned" && MENTION_DOMAINS.has(item.domain);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export function toMention(item: NotificationInboxItem): Mention {
  const copy = formatNotificationCopy(item);
  const data = item.data ?? {};
  const isChat = item.domain === "chat";
  return {
    id: item.id,
    app: notificationInboxAppId(item) as MentionApp,
    actor: text(data.actor),
    subject: isChat ? text(data.channelName) : text(data.summary),
    snippet: copy.body,
    title: copy.title,
    navigate: item.navigate,
    projectId: item.projectId ?? null,
    createdAt: item.createdAt,
    unread: item.readAt == null,
  };
}

/** The mentions among `items`, newest first. Pure: the hook and the tests share it. */
export function selectMentions(
  items: readonly NotificationInboxItem[],
  filter: MentionFilter = {},
): Mention[] {
  return items
    .filter(isMentionRow)
    .map(toMention)
    .filter((m) => (filter.app == null || m.app === filter.app) && (!filter.unreadOnly || m.unread))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/** Unread mentions per app; every app is present, with 0 when it has none. */
export function unreadMentionsByApp(mentions: readonly Mention[]): Record<MentionApp, number> {
  const counts: Record<MentionApp, number> = { docs: 0, sheets: 0, tasks: 0, meet: 0 };
  for (const m of mentions) {
    if (m.unread && m.app in counts) counts[m.app] += 1;
  }
  return counts;
}
