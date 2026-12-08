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
import { collectionsInProject, TEAM_SCOPE_PREFIX } from "@/lib/projects/project-match";
import { PERSONAL_PROJECT_ID } from "@/lib/projects/project-filter";
import { useProjects } from "@/lib/projects/projects-store";
import { docsProjectPathPrefix } from "@/docs-core/src/use-docs-project-scope";
import { useSelectedProjectIds } from "@/lib/projects/use-project-filter";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import {
  formatNotificationRelativeTime,
  notificationInboxAppId,
} from "@/notifications-core/src/notification-inbox-row-meta";
import { notificationInProjectScope } from "@/notifications-core/src/notification-scope";
import {
  groupChatNotifications,
  type NotificationGroup,
} from "@/notifications-core/src/group-chat-notifications";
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
  dueTaskRows,
  nowAndNextRows,
  recentFileRows,
  TODAY_SHOWS_ENDED_EVENTS,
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
  /** What a notification can be answered with in place; an answer marks it read. */
  quickFor: (item: NotificationInboxItem) => QuickRespond | undefined;
  openItem: (item: NotificationInboxItem) => void;
  markRead: (item: NotificationInboxItem) => void;
  openGroup: (group: NotificationGroup) => void;
  markGroupRead: (group: NotificationGroup) => void;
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
      notificationInProjectScope(item, projectIds),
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

    // Invitations that still need an answer, as the shared notification row (the same copy as in
    // Activity). One row per event: two scheduling notifications of one uid are one invitation.
    const seenInvites = new Set<string>();
    const inviteRows: DashboardRow[] = (invites.data ?? [])
      .filter((n) => n.method === "REQUEST" && n.participationStatus === "needs-action")
      .filter((n) => !seenInvites.has(n.uid) && seenInvites.add(n.uid))
      .filter((n) => {
        const inbox = (inboxItems ?? []).find((row) => row.tag === `calendar.invite:${n.uid}`);
        return inbox === undefined || notificationInProjectScope(inbox, projectIds);
      })
      .map((n) => {
        const inbox = (inboxItems ?? []).find((row) => row.tag === `calendar.invite:${n.uid}`);
        const item: NotificationInboxItem = {
          id: inbox?.id ?? `invite:${n.id}`,
          domain: "calendar",
          action: "invite",
          data: {
            actor: n.organizerName || n.organizerEmail || "Someone",
            summary: n.title || "an event",
            start: n.start ?? null,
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
          href: item.navigate,
          appId: "calendar" as const,
          unread: true,
          item,
          onOpen: () => openItem(item),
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
          item,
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
        item,
        onOpen: () => openItem(item),
      }));

    // Files: a Project's folder belongs to that Project, anything else under a Team's folder to
    // the Team; a file of one's own is personal.
    const keptFiles = (files.data ?? []).filter((entry) => {
      if (projectIds === null) return true;
      const clean = entry.path.replace(/^\/+/, "");
      const parts = clean.split("/");
      if (parts[0] === "users") return projectIds.includes(PERSONAL_PROJECT_ID);
      const inSelectedProject = projects.some((project) => {
        const prefix = docsProjectPathPrefix(project);
        return (
          projectIds.includes(project.id) &&
          prefix &&
          (clean === prefix || clean.startsWith(`${prefix}/`))
        );
      });
      const team = parts[0] === "groups" ? parts[1] : parts[0];
      return (
        inSelectedProject || (team ? projectIds.includes(`${TEAM_SCOPE_PREFIX}${team}`) : false)
      );
    });

    // Where a file or chat lives: its Project (name, colour) or else its Team (name). Personal
    // things and anything unnamed show nothing.
    const teamName = (slug: string | null | undefined) =>
      slug ? (teams.find((t) => t.slug === slug)?.displayName ?? slug) : undefined;
    const fileSource = (path: string) => {
      const clean = path.replace(/^\/+/, "");
      const project = projects
        .filter((p) => {
          const prefix = docsProjectPathPrefix(p);
          return prefix && (clean === prefix || clean.startsWith(`${prefix}/`));
        })
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (project) return { label: project.name, color: project.color ?? null };
      const parts = clean.split("/");
      const slug = parts[0] === "groups" ? parts[1] : parts[0] === "users" ? undefined : parts[0];
      const label = teamName(slug);
      return label ? { label } : undefined;
    };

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
        item,
        onOpen: () => openItem(item),
      }));

    return {
      overview: {
        nowAndNext: calendarRows({ limit: DASHBOARD_LIMITS.now }),
        needsYou: [...inviteRows, ...mentionRows, ...commentRows, ...dueRows].slice(
          0,
          DASHBOARD_LIMITS.needsYou,
        ),
        recent: recentFileRows(keptFiles, now, DASHBOARD_LIMITS.recent, fileSource),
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
