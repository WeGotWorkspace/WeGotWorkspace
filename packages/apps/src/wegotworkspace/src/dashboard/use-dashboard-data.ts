import { useEffect, useMemo, useRef } from "react";
import { createDefaultCalendarApiSource } from "@/calendar-core/src/calendar-api-source";
import { createDefaultTasksApiSource } from "@/tasks-core/src/tasks-api-source";
import { createDefaultDriveApiSource } from "@/drive-core/src/drive-api-source";
import {
  fetchCalendarSchedulingNotifications,
  respondCalendarSchedulingNotification,
  type CalendarSchedulingNotification,
  type CalendarSchedulingRespondStatus,
} from "@/lib/api/wgw/calendar-scheduling";
import { listNotifications } from "@/lib/api/wgw/notifications";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import type { QuickRespond } from "@/notifications-core/src/notification-quick-actions";
import { usePushRefreshed } from "@/lib/live/use-push-refreshed";
import { useNotificationsInbox } from "@/lib/notifications/notifications-inbox-context";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { calendarMeetJoinHref } from "@/lib/meetings/calendar-meet-link";
import { collectionsInProject } from "@/lib/projects/project-match";
import { useProjects } from "@/lib/projects/projects-store";
import {
  commentRowsOf,
  newTodayRowsOf,
  inviteRowsOf,
  mentionRowsOf,
} from "@/wegotworkspace/src/dashboard/dashboard-needs-you";
import { fileSourceOf, filesInScope } from "@/wegotworkspace/src/dashboard/dashboard-files";
import { useSelectedProjectIds } from "@/lib/projects/use-project-filter";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import { notificationInDashboardScope } from "@/notifications-core/src/notification-scope";
import {
  groupChatNotifications,
  type NotificationGroup,
} from "@/notifications-core/src/group-chat-notifications";
import {
  countUnreadByFilter,
  type ActivityFilter,
} from "@/wegotworkspace/src/dashboard/dashboard-activity";
import {
  DASHBOARD_LIMITS,
  dueTaskRows,
  nowAndNextRows,
  recentFileRows,
  TODAY_SHOWS_ENDED_EVENTS,
  type DashboardRow,
} from "@/wegotworkspace/src/dashboard/dashboard-model";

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
  /** What a notification can be answered with in place; an answer marks it read. */
  quickFor: (item: NotificationInboxItem) => QuickRespond | undefined;
  openItem: (item: NotificationInboxItem) => void;
  markRead: (item: NotificationInboxItem) => void;
  openGroup: (group: NotificationGroup) => void;
  markGroupRead: (group: NotificationGroup) => void;
};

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
  const invites = usePushRefreshed(
    () => (live ? fetchCalendarSchedulingNotifications() : Promise.resolve([])),
    ["CalendarEvent"],
  );

  const { projects, teams } = useProjects();
  const inbox = useNotificationsInbox();
  // The bell holds unread rows only; Activity is the whole inbox, read and unread (the
  // server returns the newest 100). Reloads on the Notification doorbell, and when the
  // bell's unread set changes (a row read or opened here).
  const allNotifications = usePushRefreshed(
    () =>
      live
        ? listNotifications({ foreground: true }).then((payload) => payload.list)
        : Promise.resolve(null),
    ["Notification"],
  );
  const reloadAllNotifications = allNotifications.reload;
  // The bell's unread count changes when a row is read or opened here: load the list again. Its
  // first count (the bell finishing its own load) is not a reason to read again.
  const bellUnread = inbox?.unreadCount;
  const lastBellUnread = useRef(bellUnread);
  useEffect(() => {
    const before = lastBellUnread.current;
    lastBellUnread.current = bellUnread;
    if (before === undefined || before === bellUnread) return;
    reloadAllNotifications();
  }, [bellUnread, reloadAllNotifications]);
  const inboxItems = allNotifications.data ?? inbox?.items;
  const onOpenItem = inbox?.onOpenItem;
  const markReadWhere = inbox?.markReadWhere;

  return useMemo(() => {
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const scoped = (inboxItems ?? []).filter((item) =>
      notificationInDashboardScope(item, projectIds),
    );
    const activity = [...scoped].sort(
      (a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""),
    );
    const unreadActivity = activity.filter((item) => item.readAt == null).length;
    const openItem = (item: NotificationInboxItem) => onOpenItem?.(item);
    const markRead = (item: NotificationInboxItem) =>
      void markReadWhere?.((row) => row.id === item.id);
    // A group (a channel's run of chat) is read and opened as one.
    const markGroupRead = (group: NotificationGroup) => {
      const ids = new Set(group.ids);
      void markReadWhere?.((row) => ids.has(row.id));
    };
    const openGroup = (group: NotificationGroup) => {
      openItem(group.item);
      if (group.ids.length > 1) markGroupRead(group);
    };
    const unreadChatGroups = groupChatNotifications(
      activity.filter((item) => item.domain === "chat" && item.readAt == null),
    );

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

    const respondInvite = (
      n: CalendarSchedulingNotification,
      status: CalendarSchedulingRespondStatus,
    ) =>
      void respondCalendarSchedulingNotification(n.id, status).then(() => {
        invites.reload();
        void markReadWhere?.((row) => row.tag === `calendar.invite:${n.uid}`).then(() =>
          reloadAllNotifications(),
        );
      });
    const quickFor = (item: NotificationInboxItem): QuickRespond | undefined => {
      if (item.domain === "calendar" && item.action === "invite") {
        const n = (invites.data ?? []).find((c) => item.tag === `calendar.invite:${c.uid}`);
        return n
          ? {
              rsvp: {
                status: n.participationStatus,
                respond: (status) => respondInvite(n, status),
              },
            }
          : undefined;
      }
      const messageId = item.data?.messageId;
      if (item.domain === "chat" && typeof messageId === "string" && messageId !== "") {
        return { replyable: true };
      }
      if (
        ["docs", "sheets", "tasks"].includes(item.domain) &&
        (item.action === "mentioned" || item.action === "thread_activity")
      ) {
        return { replyable: true };
      }
      return undefined;
    };

    const needs = [
      ...inviteRowsOf(invites.data ?? [], inboxItems ?? [], projectIds, openItem),
      ...mentionRowsOf(scoped, openItem),
      ...commentRowsOf(scoped, openItem),
    ];

    const newToday = newTodayRowsOf(activity, now, openItem);

    return {
      overview: {
        nowAndNext: calendarRows({ limit: DASHBOARD_LIMITS.now }),
        needsYou: [...needs, ...dueRows].slice(0, DASHBOARD_LIMITS.needsYou),
        recent: recentFileRows(
          filesInScope(files.data ?? [], projectIds, projects),
          now,
          DASHBOARD_LIMITS.recent,
          (path) => fileSourceOf(path, projects, teams),
        ),
        // Chats with something unread, as the shared notification row; a quiet channel is not listed.
        chats: unreadChatGroups.slice(0, DASHBOARD_LIMITS.chats).map((group) => ({
          id: `chat:${group.item.id}`,
          title: formatNotificationCopy(group.item).title,
          href: group.item.navigate,
          appId: "meet" as const,
          unread: true,
          item: group.item,
          more: group.more,
          onOpen: () => openGroup(group),
        })),
      },
      today: {
        agenda: calendarRows({
          includeEnded: TODAY_SHOWS_ENDED_EVENTS,
          includeAllDay: true,
          limit: 50,
        }),
        tasks: dueRows,
        newToday,
      },
      activity,
      unreadActivity,
      unreadByFilter: countUnreadByFilter(scoped),
      loading: calendar.loading || tasks.loading || files.loading,
      quickFor,
      openItem,
      markRead,
      openGroup,
      markGroupRead,
    };
  }, [
    calendar,
    tasks,
    files,
    projects,
    teams,
    invites,
    projectIds,
    inboxItems,
    onOpenItem,
    markReadWhere,
    now,
  ]);
}
