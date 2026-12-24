import { useCallback, useMemo } from "react";
import { useNotificationsInbox } from "@/lib/notifications/notifications-inbox-context";
import {
  isMentionRow,
  selectMentions,
  unreadMentionsByApp,
  type Mention,
  type MentionApp,
} from "@/notifications-core/src/mentions";

export type UseMentionsResult = {
  /** Newest first. Empty while there is no inbox (signed out, or a story without a provider). */
  mentions: readonly Mention[];
  /** Unread mentions in `app`, or in every app when none is given. */
  unreadCount: number;
  /** Unread mentions per app, whatever `app` is: a dashboard shows all of them. */
  unreadByApp: Readonly<Record<MentionApp, number>>;
  /** Marks one mention read: the tray updates at once, then the server is told. */
  markRead: (id: string) => Promise<void>;
  /** Marks every unread mention in `app` (or in every app) read. */
  markAllRead: () => Promise<void>;
  /** Opens the mention the way the inbox does: marks it read and navigates. */
  open: (id: string) => void;
};

/**
 * Mentions for me, from the notification inbox (#2591): "unread mentions in this app" or
 * "everywhere", with no request of its own. The inbox already refreshes on the `Notification`
 * doorbell, so a new mention shows without a poll.
 */
export function useMentions(options: { app?: MentionApp } = {}): UseMentionsResult {
  const inbox = useNotificationsInbox();
  const items = inbox?.items;
  const all = useMemo(() => selectMentions(items ?? []), [items]);
  const app = options.app;
  const mentions = useMemo(() => (app ? all.filter((m) => m.app === app) : all), [all, app]);
  const unreadByApp = useMemo(() => unreadMentionsByApp(all), [all]);
  const unreadCount = app
    ? unreadByApp[app]
    : Object.values(unreadByApp).reduce((a, b) => a + b, 0);

  const markReadWhere = inbox?.markReadWhere;
  const markRead = useCallback(
    (id: string) =>
      markReadWhere?.((row) => row.id === id && isMentionRow(row)) ?? Promise.resolve(),
    [markReadWhere],
  );
  const markAllRead = useCallback(() => {
    const inApp = new Set(mentions.map((m) => m.id));
    return markReadWhere?.((row) => inApp.has(row.id)) ?? Promise.resolve();
  }, [markReadWhere, mentions]);

  const onOpenItem = inbox?.onOpenItem;
  const open = useCallback(
    (id: string) => {
      const row = items?.find((item) => item.id === id && isMentionRow(item));
      if (row) onOpenItem?.(row);
    },
    [items, onOpenItem],
  );

  return { mentions, unreadCount, unreadByApp, markRead, markAllRead, open };
}
