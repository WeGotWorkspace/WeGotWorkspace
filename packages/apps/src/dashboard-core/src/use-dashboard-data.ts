import { useEffect, useMemo } from "react";
import { createDefaultCalendarApiSource } from "@/calendar-core/src/calendar-api-source";
import { createDefaultTasksApiSource } from "@/tasks-core/src/tasks-api-source";
import { createDefaultDriveApiSource } from "@/drive-core/src/drive-api-source";
import { listChatChannels } from "@/lib/api/wgw/meet-chat";
import {
  fetchCalendarSchedulingNotifications,
  respondCalendarSchedulingNotification,
  type CalendarSchedulingRespondStatus,
} from "@/lib/api/wgw/calendar-scheduling";
import { listNotifications } from "@/lib/api/wgw/notifications";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { usePushRefreshed } from "@/lib/live/use-push-refreshed";
import { useNotificationsInbox } from "@/lib/notifications/notifications-inbox-context";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { calendarMeetJoinHref } from "@/lib/meetings/calendar-meet-link";
import { collectionsInProject } from "@/lib/projects/project-match";
import { useSelectedProjectIds } from "@/lib/projects/use-project-filter";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import {
  formatNotificationRelativeTime,
  notificationInboxAppId,
} from "@/notifications-core/src/notification-inbox-row-meta";
import { notificationInProjectScope } from "@/notifications-core/src/notification-scope";
import { toMention } from "@/notifications-core/src/mentions";
import { isMentionRow } from "@/notifications-core/src/mentions";
import {
  ACTIVITY_FILTERS,
  countUnreadByFilter,
  matchesActivityFilter,
  type ActivityFilter,
} from "@/dashboard-core/src/dashboard-activity";
import {
  DASHBOARD_LIMITS,
  chatRows,
  dueTaskRows,
  nowAndNextRows,
  recentFileRows,
  type DashboardRow,
} from "@/dashboard-core/src/dashboard-model";

export type DashboardData = {
  overview: {
    nowAndNext: DashboardRow[];
    needsYou: DashboardRow[];
    recent: DashboardRow[];
    chats: DashboardRow[];
  };
  today: { agenda: DashboardRow[]; tasks: DashboardRow[]; newToday: DashboardRow[] };
  /** Inbox rows in the Project scope, newest first. */
  activity: NotificationInboxItem[];
  unreadActivity: number;
  unreadByFilter: Record<ActivityFilter, number>;
  /** True while a source has not had its first answer. */
  loading: boolean;
  openItem: (item: NotificationInboxItem) => void;
  markRead: (item: NotificationInboxItem) => void;
};

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * The dashboard's reads, narrowed by the suite's Project filter. Every source rides the push
 * doorbell (`usePushRefreshed`); notifications come from the inbox, which already does.
 */
export function useDashboardData(now: Date): DashboardData {
  const live = wgwLiveApiEnabled();
  const projectIds = useSelectedProjectIds();
  const calendar = usePushRefreshed(
    () => createDefaultCalendarApiSource().loadBootstrap(),
    ["CalendarEvent", "Calendar"],
  );
  const tasks = usePushRefreshed(
    () => createDefaultTasksApiSource().loadBootstrap(),
    ["Task", "TaskList"],
  );
  const files = usePushRefreshed(async () => {
    const ops = createDefaultDriveApiSource().createOperations();
    const page = await ops?.listAllFiles?.({ offset: 0, limit: 40 });
    return page?.entries ?? [];
  }, ["FileNode"]);
  const channels = usePushRefreshed(
    () => (live ? listChatChannels() : Promise.resolve([])),
    ["ChatChannel", "ChatMessage"],
  );
  const invites = usePushRefreshed(
    () => (live ? fetchCalendarSchedulingNotifications() : Promise.resolve([])),
    ["CalendarEvent"],
  );

  const inbox = useNotificationsInbox();
  // The bell holds unread rows only; Activity is the whole inbox, read and unread (the
  // server returns the newest 100). Reloads on the Notification doorbell, and when the
  // bell's unread set changes (a row read or opened here).
  const allNotifications = usePushRefreshed(
    () => (live ? listNotifications().then((payload) => payload.list) : Promise.resolve(null)),
    ["Notification"],
  );
  const reloadAllNotifications = allNotifications.reload;
  const bellUnread = inbox?.unreadCount;
  useEffect(() => {
    reloadAllNotifications();
  }, [bellUnread, reloadAllNotifications]);
  const inboxItems = allNotifications.data ?? inbox?.items;
  const onOpenItem = inbox?.onOpenItem;
  const markReadWhere = inbox?.markReadWhere;

  return useMemo(() => {
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const scoped = (inboxItems ?? []).filter((item) =>
      notificationInProjectScope(item, projectIds),
    );
    const activity = [...scoped].sort(
      (a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""),
    );
    const unreadActivity = activity.filter((item) => item.readAt == null).length;
    const openItem = (item: NotificationInboxItem) => onOpenItem?.(item);
    const markRead = (item: NotificationInboxItem) =>
      void markReadWhere?.((row) => row.id === item.id);

    // Calendar: only the calendars the filter keeps.
    const boot = calendar.data?.data;
    const keptCalendars = boot ? collectionsInProject(boot.calendars, projectIds) : [];
    const keptCalendarIds = new Set(keptCalendars.map((c) => c.id));
    const events = boot
      ? boot.events.filter((event) =>
          Object.keys(event.calendarIds ?? {}).some((id) => keptCalendarIds.has(id)),
        )
      : [];
    const calendarRows = (opts: Parameters<typeof nowAndNextRows>[6]) =>
      boot
        ? nowAndNextRows(events, keptCalendars, origin, now, calendarMeetJoinHref, undefined, opts)
        : [];

    // Tasks: only the lists the filter keeps.
    const tboot = tasks.data?.data;
    const keptLists = tboot ? collectionsInProject(tboot.taskLists, projectIds) : [];
    const keptListIds = new Set(keptLists.map((l) => l.id));
    const keptTasks = tboot ? tboot.tasks.filter((t) => keptListIds.has(t.taskListId)) : [];
    const due = dueTaskRows(keptTasks, keptLists, now, 50);
    // Tasks of one's own lists that are due count as "Assigned to me" for the filter.
    const dueRows = due.rows.map((row) => ({ ...row, kind: "assigned" as const }));

    const inviteRows: DashboardRow[] = (invites.data ?? [])
      .filter((n) => n.method === "REQUEST" && n.participationStatus === "needs-action")
      .map((n) => {
        const respond = (status: CalendarSchedulingRespondStatus) => () =>
          void respondCalendarSchedulingNotification(n.id, status).then(() => invites.reload());
        return {
          id: `invite:${n.id}`,
          title: n.title || "Invitation",
          detail: "Invite",
          kind: "invites" as const,
          href: "/calendar",
          appId: "calendar" as const,
          actions: [
            { label: "Accept", primary: true, onClick: respond("accepted") },
            { label: "Decline", onClick: respond("declined") },
          ],
        };
      });

    const mentionRows: DashboardRow[] = scoped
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
          onOpen: () => openItem(item),
        };
      });
    const commentRows: DashboardRow[] = scoped
      .filter(
        (item) =>
          item.readAt == null && item.domain === "docs" && item.action === "thread_activity",
      )
      .map((item) => ({
        id: `comment:${item.id}`,
        title: formatNotificationCopy(item).title,
        href: item.navigate,
        appId: "docs" as const,
        meta: formatNotificationRelativeTime(item.createdAt),
        unread: true,
        onOpen: () => openItem(item),
      }));

    // Files: a Team's folder belongs to that Team; a file of one's own is personal.
    const keptFiles = (files.data ?? []).filter((entry) => {
      if (projectIds === null) return true;
      const top = entry.path.replace(/^\/+/, "").split("/")[0] ?? "";
      return top === "users" ? projectIds.includes("") : projectIds.includes(`team:${top}`);
    });
    const keptChannels = collectionsInProject(
      (channels.data ?? []).map((c) => ({ ...c, projectId: c.projectId ?? null })),
      projectIds,
    );

    const today0 = startOfDay(now);
    const newToday: DashboardRow[] = activity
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
        onOpen: () => openItem(item),
      }));

    return {
      overview: {
        nowAndNext: calendarRows({ limit: DASHBOARD_LIMITS.now }),
        needsYou: [...inviteRows, ...mentionRows, ...commentRows, ...dueRows].slice(
          0,
          DASHBOARD_LIMITS.needsYou,
        ),
        recent: recentFileRows(keptFiles, now, DASHBOARD_LIMITS.recent),
        chats: chatRows(keptChannels, DASHBOARD_LIMITS.chats),
      },
      today: {
        agenda: calendarRows({ includeEnded: true, includeAllDay: true, limit: 50 }),
        tasks: dueRows,
        newToday,
      },
      activity,
      unreadActivity,
      unreadByFilter: countUnreadByFilter(scoped),
      loading: calendar.loading || tasks.loading || files.loading || channels.loading,
      openItem,
      markRead,
    };
  }, [
    calendar,
    tasks,
    files,
    channels,
    invites,
    projectIds,
    inboxItems,
    onOpenItem,
    markReadWhere,
    now,
  ]);
}
