import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import { Temporal } from "@/lib/datetime/temporal";
import { occurrencesInRange } from "@/calendar-core/src/calendar-event-model";
import type { JmapCalendarEvent } from "@/lib/jmap-client/calendars/types";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import type { WgwDriveDirectoryEntry } from "@/lib/api/wgw/types";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import { docsHrefFromApiPath } from "@/lib/files/docs-route-search";
import { meetingUrlFromCalendarEvent } from "@/lib/meetings/calendar-meet-link";
import { isTaskCompleted, parseDueDateValue, taskListTitle } from "@/lib/models/task-fields";
import { formatRelativeDay } from "@/lib/datetime/format-list-date";

/** One line on the dashboard: a coloured tile, a title, a quiet detail, something on the right. */
export type DashboardRow = {
  id: string;
  title: string;
  /** Quiet text after the title: time range, folder, "on <file>". */
  detail?: string;
  /** What the row opens (an app path). */
  href: string;
  /** The app the row belongs to: its icon is the row's tile, as in the app rail. */
  appId: WorkspaceAppId;
  /** Right-hand text: how long ago. */
  meta?: string;
  /** Where the row lives (a calendar, a task list, a Project or Team): a colour dot and a name on the right. */
  source?: DashboardSource;
  /** Overdue/due-today colouring on `detail`. */
  tone?: "warn" | "error";
  /** Unread chats and notifications read heavier. */
  unread?: boolean;
  /** A meeting link to join, when the row is a meeting that has not ended. */
  joinHref?: string;
  /** Opens the row some other way than a link (an inbox row marks itself read first). */
  onOpen?: () => void;
  /** Which activity filter keeps this row; rows without one are hidden while a filter is on. */
  kind?: "mentions" | "invites" | "shared" | "assigned";
  /** The notification behind the row: it then shows as the shared notification row, as in Activity and the bell. */
  item?: NotificationInboxItem;
  /** Messages grouped under an inbox row (a channel's run of chat): a "+ N more" tag. */
  more?: number;
  /** A count chip on the right ("3 new"). */
  tag?: string;
};

export type DashboardSource = { label: string; color?: string | null };

/** A source needs a name; without one the row shows nothing there (never a generic app label). */
function sourceOf(
  name: string | null | undefined,
  color: string | null | undefined,
): { source?: DashboardSource } {
  const label = name?.trim();
  return label ? { source: { label, color: color || null } } : {};
}

/**
 * Today's Agenda lists events that have not ended (all-day ones stay all day, a running one
 * stays). Set to true to bring the finished events back; the minute clock re-runs the filter.
 */
export const TODAY_SHOWS_ENDED_EVENTS = false;

/** The dashboard's caps: a glance, not a list app. */
/**
 * How many files the dashboard asks Drive for before narrowing to the Project filter and showing
 * `DASHBOARD_LIMITS.recent`. The filter runs here on the client, so the page must be wide enough
 * that a Team or Project whose files are not among the newest ones still has its latest few.
 * 100 is the most the search endpoint accepts (`UnifiedSearchRequest`): one request for the 100
 * newest files across all drives.
 */
export const DASHBOARD_FILES_FETCH_LIMIT = 100;

export const DASHBOARD_LIMITS = { now: 4, needsYou: 6, recent: 5, chats: 4 } as const;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function clock(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

function plainClock(value: Temporal.PlainDateTime): string {
  return `${String(value.hour).padStart(2, "0")}:${String(value.minute).padStart(2, "0")}`;
}

/**
 * "Now & next": occurrences that run today and have not ended, soonest first, found the
 * way the Calendar finds them (`occurrencesInRange`, so series and overrides count). A
 * meeting with a link gets a Join action. All-day events stay out: the Calendar owns them.
 */
export function nowAndNextRows(
  events: readonly JmapCalendarEvent[],
  calendars: readonly CalendarInfo[],
  workspaceOrigin: string,
  now: Date,
  joinHrefFor: (meetingUrl: string, origin: string) => string | null,
  sessionEmail?: string,
  options: { includeEnded?: boolean; includeAllDay?: boolean; limit?: number } = {},
): DashboardRow[] {
  const today = Temporal.PlainDate.from({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  });
  const nowLocal = Temporal.PlainDateTime.from({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: now.getHours(),
    minute: now.getMinutes(),
  });
  const wireById = new Map(events.map((event) => [event.id, event]));
  return occurrencesInRange(
    [...events],
    {
      start: today.toPlainDateTime().toString(),
      end: today.add({ days: 1 }).toPlainDateTime().toString(),
    },
    { calendars: [...calendars], sessionEmail },
  )
    .filter(
      (o) =>
        (options.includeAllDay || !o.allDay) &&
        (options.includeEnded || o.allDay || Temporal.PlainDateTime.compare(o.end, nowLocal) > 0),
    )
    .slice(0, options.limit ?? DASHBOARD_LIMITS.now)
    .map((o): DashboardRow => {
      const wire = wireById.get(o.eventId);
      const meetingUrl = wire ? meetingUrlFromCalendarEvent(wire) : "";
      const joinHref = meetingUrl ? joinHrefFor(meetingUrl, workspaceOrigin) : null;
      return {
        id: o.key,
        title: o.title.trim() || "Untitled event",
        detail: o.allDay ? "All day" : `${plainClock(o.start)}–${plainClock(o.end)}`,
        href: "/calendar",
        appId: "calendar",
        ...(joinHref ? { joinHref } : {}),
        ...sourceOf(calendars.find((c) => c.id === o.calendarId)?.name, o.color),
      };
    });
}

/** Open tasks due today or earlier, the most overdue first. */
export function dueTaskRows(
  tasks: readonly Task[],
  lists: readonly TaskList[],
  now: Date,
  limit: number,
): { rows: DashboardRow[]; total: number } {
  const today = startOfDay(now).getTime();
  const listById = new Map(lists.map((l) => [l.id, l]));
  const due = tasks
    .filter((task) => !isTaskCompleted(task))
    .flatMap((task) => {
      const date = parseDueDateValue(task.due);
      if (!date || startOfDay(date).getTime() > today) return [];
      return [{ task, date }];
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const rows = due.slice(0, limit).map(({ task, date }): DashboardRow => {
    const list = listById.get(task.taskListId);
    const overdue = startOfDay(date).getTime() < today;
    return {
      id: `task:${task.id}`,
      title: taskListTitle(task, "Untitled task"),
      detail: overdue ? `Due ${formatRelativeDay(date, now, { capitalised: false })}` : "Due today",
      tone: overdue ? "error" : "warn",
      href: `/tasks/state/all?task=${encodeURIComponent(task.id)}`,
      appId: "tasks",
      ...sourceOf(list?.name, list?.color),
    };
  });
  return { rows, total: due.length };
}

/** Files by what they open in: Markdown in Docs, YCSV in Sheets, the rest in Drive. */
export function fileOpenTarget(path: string): { appId: WorkspaceAppId; href: string } {
  const lower = path.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".txt")) {
    return { appId: "docs", href: docsHrefFromApiPath(path) };
  }
  if (lower.endsWith(".ycsv")) {
    return {
      appId: "sheets",
      href: `/sheets?file=${encodeURIComponent(path.replace(/^\/+/, ""))}`,
    };
  }
  const folder = path.replace(/\/[^/]*$/, "") || "/";
  return { appId: "drive", href: `/drive?path=${encodeURIComponent(folder)}` };
}

/** "Pick up where you left off": the newest files across the viewer's drives. */
export function recentFileRows(
  entries: readonly WgwDriveDirectoryEntry[],
  now: Date,
  limit: number,
  sourceFor?: (path: string) => DashboardSource | undefined,
): DashboardRow[] {
  return entries
    .filter((entry) => entry.type === "file")
    .slice(0, limit)
    .map((entry) => {
      const target = fileOpenTarget(entry.path);
      const when = entry.time > 0 ? new Date(entry.time * 1000) : null;
      return {
        id: `file:${entry.path}`,
        title: entry.name,
        href: target.href,
        appId: target.appId,
        meta: when ? relativeStamp(when, now) : undefined,
        ...(sourceFor?.(entry.path) ? { source: sourceFor(entry.path) } : {}),
      };
    });
}

/** Time today, "Yesterday", else day and month: the list norm, kept short. */
export function relativeStamp(date: Date, now: Date): string {
  const days = Math.round((startOfDay(now).getTime() - startOfDay(date).getTime()) / 86_400_000);
  if (days <= 0) return clock(date);
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export type DashboardChannel = {
  projectId?: string | null;
  groupSlug?: string | null;
  id: string;
  name: string;
  kind: "channel" | "meeting" | "dm";
  color?: string | null;
  dmPeer?: string | null;
  unreadCount?: number;
};

/** Chats: the ones with unread first, then the rest by name. No last-activity time exists yet. */
export function chatRows(
  channels: readonly DashboardChannel[],
  limit: number,
  sourceFor?: (channel: DashboardChannel) => DashboardSource | undefined,
): DashboardRow[] {
  return [...channels]
    .sort((a, b) => (b.unreadCount ?? 0) - (a.unreadCount ?? 0) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((channel) => {
      const unread = (channel.unreadCount ?? 0) > 0;
      const dm = channel.kind === "dm" && channel.dmPeer;
      return {
        id: `chat:${channel.id}`,
        title: dm ? channel.name : `# ${channel.name}`,
        href: dm
          ? `/meet/dms/${encodeURIComponent(channel.dmPeer as string)}`
          : `/meet/channels/${encodeURIComponent(channel.id)}`,
        appId: "meet",
        unread,
        tag: unread ? `${channel.unreadCount} new` : undefined,
        ...(sourceFor?.(channel) ? { source: sourceFor(channel) } : {}),
      };
    });
}
