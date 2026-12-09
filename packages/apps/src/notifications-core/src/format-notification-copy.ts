import type {
  NotificationCopy,
  NotificationFacts,
  NotificationInboxItem,
} from "@/lib/models/notifications-types";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Tray / OS toast copy. Storybook fixtures use the same raw `data` shape as live producers.
 * When `data` is missing/empty, stored title/body win (legacy rows).
 */
export function formatNotificationCopy(
  item: Pick<NotificationInboxItem, "domain" | "action" | "data" | "title" | "body">,
): NotificationCopy {
  const data = item.data;
  if (data == null || Object.keys(data).length === 0) {
    return { title: item.title, body: item.body };
  }
  const key = `${item.domain}.${item.action}`;
  switch (key) {
    case "docs.shared":
      return formatDocsShared(data);
    case "docs.thread_activity":
      return formatDocsThreadActivity(data);
    case "docs.mentioned":
    case "sheets.mentioned":
    case "tasks.mentioned":
      return formatThreadMentioned(item.domain, data);
    case "calendar.alert_due":
    case "tasks.alert_due":
      return formatAlertDue(item.domain, data);
    case "calendar.invite":
      return formatCalendarInvite(data);
    case "calendar.rsvp":
      return formatCalendarRsvp(data);
    case "calendar.shared":
    case "notes.shared":
    case "tasks.list_shared":
      return formatCollectionShared(item.domain, data);
    case "tasks.status_changed":
      return formatTaskStatusChanged(data);
    case "tasks.assigned":
      return formatTaskAssigned(data);
    case "chat.message_posted":
      return formatChatMessagePosted(data);
    case "chat.mentioned":
      return formatChatMentioned(data);
    case "meet.started":
      return formatMeetStarted(data);
    default:
      return { title: item.title, body: item.body };
  }
}

function formatDocsShared(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  let fileName = trimStr(data.fileName);
  const path = trimStr(data.path);
  if (!fileName) {
    fileName = path ? basename(path) || path : "a document";
  }
  return withActorTitle(actor, ` shared ${fileName}`, pathSubtitle(path || fileName, fileName));
}

function formatDocsThreadActivity(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  let fileName = trimStr(data.fileName);
  const path = trimStr(data.path);
  if (!fileName) {
    fileName = path ? basename(path) || path : "a document";
  }
  const kind = trimStr(data.kind) || "comment";
  const isReply = data.isReply === true;
  const snippet = trimStr(data.snippet) || null;
  const noun = kind === "suggestion" ? "suggestion" : "comment";
  const titleRest = isReply
    ? ` replied on ${fileName}`
    : noun === "comment"
      ? ` commented on ${fileName}`
      : ` left a ${noun} on ${fileName}`;
  return withActorTitle(actor, titleRest, snippet);
}

/** Match PHP ThreadMentionedNotify::formatCopy (#2591). */
function formatThreadMentioned(domain: string, data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  const label = trimStr(data.summary);
  const fallback =
    domain === "sheets" ? "a spreadsheet" : domain === "tasks" ? "a task" : "a document";
  return withActorTitle(
    actor,
    ` mentioned you on ${label || fallback}`,
    trimStr(data.snippet) || null,
  );
}

function formatAlertDue(domain: string, data: NotificationFacts): NotificationCopy {
  let title = trimStr(data.summary);
  if (!title) {
    title = domain === "tasks" ? "Task reminder" : "Calendar reminder";
  }
  const start = parseDate(data.start);
  const end = parseDate(data.end);
  return {
    title,
    body: start ? whenLabel(domain, start, end) : null,
  };
}

function formatCalendarInvite(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  let summary = trimStr(data.summary);
  if (!summary) {
    summary = "an event";
  }
  const start = parseDate(data.start);
  const end = parseDate(data.end);
  // A place, or else the video call the invite links to.
  const location = trimStr(data.location) || (trimStr(data.url) ? "Video call" : null);
  const parts: string[] = [];
  if (start) {
    parts.push(inviteWhenLabel(start, end, trimStr(data.start)));
  }
  if (location) {
    parts.push(location);
  }
  return withActorTitle(
    actor,
    ` invited you to ${summary}`,
    parts.length === 0 ? null : parts.join(" · "),
  );
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** "sent 3 photos" / "shared a file" from the message's counts, when it has no text. */
function attachmentSnippet(data: NotificationFacts): string {
  const photos = count(data.attachmentCount);
  const files = count(data.fileCount);
  const photoText = photos === 1 ? "a photo" : photos > 1 ? `${photos} photos` : "";
  const fileText = files === 1 ? "a file" : files > 1 ? `${files} files` : "";
  if (photoText && fileText) return `sent ${photoText} and ${fileText}`;
  if (photoText) return `sent ${photoText}`;
  return fileText ? `shared ${fileText}` : "";
}

function formatChatMessagePosted(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  const isDm =
    data.isDm === true ||
    trimStr(data.channelKind) === "dm" ||
    trimStr(data.channelUri).startsWith("chat-dm-");
  const where = channelTitle(trimStr(data.channelKind), trimStr(data.channelName));
  const snippet = trimStr(data.snippet) || attachmentSnippet(data) || "New message";
  return withActorTitle(actor, isDm ? " messaged you" : ` in ${where}`, snippet);
}

function formatChatMentioned(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  const isDm =
    data.isDm === true ||
    trimStr(data.channelKind) === "dm" ||
    trimStr(data.channelUri).startsWith("chat-dm-");
  const where = channelTitle(trimStr(data.channelKind), trimStr(data.channelName));
  const snippet = trimStr(data.snippet) || attachmentSnippet(data) || "mentioned you";
  return withActorTitle(
    actor,
    isDm ? " mentioned you in a direct message" : ` mentioned you in ${where}`,
    snippet,
  );
}

function formatCalendarRsvp(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  let summary = trimStr(data.summary);
  if (!summary) {
    summary = "an event";
  }
  const status = rsvpStatusLabel(trimStr(data.participationStatus));
  const start = parseDate(data.start);
  const end = parseDate(data.end);
  return withActorTitle(
    actor,
    ` ${status} ${summary}`,
    start ? whenLabel("calendar", start, end) : null,
  );
}

function formatCollectionShared(domain: string, data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  let name =
    trimStr(data.calendarName) ||
    trimStr(data.notebookName) ||
    trimStr(data.listName) ||
    trimStr(data.collectionName);
  if (!name) {
    name = domain === "notes" ? "a notebook" : domain === "tasks" ? "a task list" : "a calendar";
  }
  const access = trimStr(data.access) || "read";
  const noun = domain === "notes" ? "notebook" : domain === "tasks" ? "task list" : "calendar";
  return withActorTitle(actor, ` shared ${name}`, `${noun} access: ${access}`);
}

function formatTaskStatusChanged(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  let summary = trimStr(data.summary);
  if (!summary) {
    summary = "a task";
  }
  // The status is the verb, in the Tasks app's own words ("Not started" going back = reopened).
  // An unknown or future status falls back to "updated"; there is never a separate status line.
  const status = trimStr(data.toStatus);
  const verb = Object.hasOwn(STATUS_VERBS, status) ? STATUS_VERBS[status] : "updated";
  return withActorTitle(actor, ` ${verb} ${summary}`, null);
}

const STATUS_VERBS: Record<string, string> = {
  "in-process": "started",
  completed: "completed",
  cancelled: "cancelled",
  "needs-action": "reopened",
};

function formatTaskAssigned(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  const summary = trimStr(data.summary) || "a task";
  return withActorTitle(actor, ` assigned you ${summary}`, null);
}

function formatMeetStarted(data: NotificationFacts): NotificationCopy {
  const actor = trimStr(data.actor) || "Someone";
  // The room's name; the room id is not shown.
  const roomName = trimStr(data.roomName) || null;
  return withActorTitle(actor, " started a meeting", roomName);
}

function rsvpStatusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case "accepted":
    case "accept":
      return "accepted";
    case "declined":
    case "decline":
      return "declined";
    case "tentative":
      return "tentatively accepted";
    default:
      return "responded to";
  }
}

function withActorTitle(actor: string, titleRest: string, body: string | null): NotificationCopy {
  return {
    title: `${actor}${titleRest}`,
    titleActor: actor,
    titleRest,
    body,
  };
}

/**
 * When an invite happens: "Tue 8 Dec · 21:37 · 15 min" (a day and time, then how long), the day
 * alone for an all-day event (a date without a time), the full range when it crosses midnight.
 */
function inviteWhenLabel(start: Date, end: Date | null, rawStart: string): string {
  if (rawStart !== "" && !rawStart.includes("T")) return formatDay(start);
  if (!end || end.getTime() <= start.getTime() || !sameYmd(start, end)) {
    return whenLabel("calendar", start, end);
  }
  const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const length = hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  return `${formatDay(start)} · ${formatTime(start)} · ${length}`;
}

/** Match PHP AlertDueNotify::whenLabel (D j M · H:i). */
export function whenLabel(domain: string, start: Date, end: Date | null): string {
  const day = formatDay(start);
  const startTime = formatTime(start);
  if (domain === "tasks") {
    return `Due ${day} · ${startTime}`;
  }
  if (end && end.getTime() !== start.getTime()) {
    const endTime = formatTime(end);
    if (sameYmd(start, end)) {
      return `${day} · ${startTime} – ${endTime}`;
    }
    return `${day} · ${startTime} – ${formatDay(end)} · ${endTime}`;
  }
  return `${day} · ${startTime}`;
}

function channelTitle(kind: string, channelName: string): string {
  const name = channelName || "chat";
  if (kind === "meeting") {
    return name;
  }
  return `#${name.toLowerCase()}`;
}

function pathSubtitle(path: string, name: string): string | null {
  const normalized = path.trim();
  if (!normalized || normalized === name) {
    return null;
  }
  return normalized;
}

function basename(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || path;
}

function trimStr(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return null;
  }
  return new Date(ms);
}

/** Format in the instant's UTC components to match PHP ATOM Z fixtures. */
function formatDay(d: Date): string {
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

function formatTime(d: Date): string {
  const h = String(d.getUTCHours()).padStart(2, "0");
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function sameYmd(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

/**
 * The object a title names ("Stand-up design", "#research", a file): it keeps full ink
 * while the verb around it dims. Empty when the title has no single object.
 */
export function notificationCopyObject(
  item: Pick<NotificationInboxItem, "domain" | "action" | "data">,
): string {
  const data = item.data;
  if (data == null) return "";
  switch (`${item.domain}.${item.action}`) {
    case "docs.shared":
    case "docs.thread_activity": {
      const path = trimStr(data.path);
      return trimStr(data.fileName) || (path ? basename(path) || path : "");
    }
    case "docs.mentioned":
    case "sheets.mentioned":
    case "tasks.mentioned":
    case "calendar.invite":
    case "calendar.rsvp":
    case "tasks.status_changed":
    case "tasks.assigned":
      return trimStr(data.summary);
    case "calendar.shared":
    case "notes.shared":
    case "tasks.list_shared":
      return (
        trimStr(data.calendarName) ||
        trimStr(data.notebookName) ||
        trimStr(data.listName) ||
        trimStr(data.collectionName)
      );
    case "chat.message_posted":
    case "chat.mentioned": {
      const isDm =
        data.isDm === true ||
        trimStr(data.channelKind) === "dm" ||
        trimStr(data.channelUri).startsWith("chat-dm-");
      return isDm ? "" : channelTitle(trimStr(data.channelKind), trimStr(data.channelName));
    }
    default:
      return "";
  }
}
