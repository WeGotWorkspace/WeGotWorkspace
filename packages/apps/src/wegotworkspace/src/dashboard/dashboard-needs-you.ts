import type { CalendarSchedulingNotification } from "@/lib/api/wgw/calendar-scheduling";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import {
  formatNotificationRelativeTime,
  notificationInboxAppId,
} from "@/notifications-core/src/notification-inbox-row-meta";
import { notificationDestination } from "@/lib/notifications/notification-destination";
import { isMentionRow, toMention } from "@/notifications-core/src/mentions";
import {
  ACTIVITY_FILTERS,
  matchesActivityFilter,
} from "@/wegotworkspace/src/dashboard/dashboard-activity";
import { notificationInDashboardScope } from "@/notifications-core/src/notification-scope";
import type { DashboardRow } from "@/wegotworkspace/src/dashboard/dashboard-model";

type Open = (item: NotificationInboxItem) => void;

/**
 * Invitations that still need an answer, as the shared notification row (the same copy as in
 * Activity). One row per event: two scheduling notifications of one uid are one invitation.
 */
export function inviteRowsOf(
  invites: readonly CalendarSchedulingNotification[],
  inboxItems: readonly NotificationInboxItem[],
  projectIds: string[] | null,
  openItem: Open,
): DashboardRow[] {
  const seen = new Set<string>();
  return invites
    .filter((n) => n.method === "REQUEST" && n.participationStatus === "needs-action")
    .filter((n) => !seen.has(n.uid) && seen.add(n.uid))
    .filter((n) => {
      // An invitation whose inbox row is out of the Project scope is out too; no row, no filter.
      const row = inboxItems.find((i) => i.tag === `calendar.invite:${n.uid}`);
      return row === undefined || notificationInDashboardScope(row, projectIds);
    })
    .map((n) => {
      const inbox = inboxItems.find((row) => row.tag === `calendar.invite:${n.uid}`);
      const item: NotificationInboxItem = {
        // No inbox row: the event uid stands in (never a made-up id the server would reject).
        id: inbox?.id ?? n.uid,
        domain: "calendar",
        action: "invite",
        data: {
          actor: n.organizerName || n.organizerEmail || "Someone",
          summary: n.title || "an event",
          // An all-day start is a date, not the UTC midnight instant the API sends.
          start: n.allDay && n.start ? n.start.slice(0, 10) : (n.start ?? null),
          end: n.end ?? null,
          location: n.location ?? null,
          url: n.url ?? null,
        },
        title: n.title,
        body: null,
        navigate: inbox?.navigate ?? "/calendar",
        tag: `calendar.invite:${n.uid}`,
        readAt: null,
        createdAt: inbox?.createdAt ?? null,
      };
      return {
        id: `invite:${n.id}`,
        title: n.title || "Invitation",
        kind: "invites" as const,
        href: notificationDestination(item),
        appId: "calendar" as const,
        unread: true,
        item,
        onOpen: () => openItem(item),
      };
    });
}

/** Unread mentions of the user, as the shared notification row. */
export function mentionRowsOf(
  scoped: readonly NotificationInboxItem[],
  openItem: Open,
): DashboardRow[] {
  return scoped
    .filter((item) => isMentionRow(item) && item.readAt == null)
    .map((item) => {
      const m = toMention(item);
      return {
        id: `mention:${m.id}`,
        kind: "mentions" as const,
        title: m.snippet ?? m.title,
        detail: m.subject ? `on ${m.subject}` : undefined,
        href: m.navigate,
        appId: m.app,
        meta: formatNotificationRelativeTime(m.createdAt),
        unread: true,
        item,
        onOpen: () => openItem(item),
      };
    });
}

/** Unread activity on documents the user takes part in. */
export function commentRowsOf(
  scoped: readonly NotificationInboxItem[],
  openItem: Open,
): DashboardRow[] {
  return scoped
    .filter(
      (item) => item.readAt == null && item.domain === "docs" && item.action === "thread_activity",
    )
    .map((item) => ({
      id: `comment:${item.id}`,
      title: formatNotificationCopy(item).title,
      href: item.navigate,
      appId: "docs" as const,
      meta: formatNotificationRelativeTime(item.createdAt),
      unread: true,
      item,
      onOpen: () => openItem(item),
    }));
}

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** What arrived today, newest first (the activity list is already sorted), as shared rows. */
export function newTodayRowsOf(
  activity: readonly NotificationInboxItem[],
  now: Date,
  openItem: Open,
): DashboardRow[] {
  const today0 = startOfDay(now);
  return activity
    .filter((item) => Date.parse(item.createdAt ?? "") >= today0)
    .slice(0, 8)
    .map((item) => ({
      id: `new:${item.id}`,
      kind: ACTIVITY_FILTERS.find((f) => matchesActivityFilter(item, f)),
      title: formatNotificationCopy(item).title,
      href: item.navigate,
      appId: notificationInboxAppId(item),
      meta: formatNotificationRelativeTime(item.createdAt),
      unread: item.readAt == null,
      item,
      onOpen: () => openItem(item),
    }));
}
