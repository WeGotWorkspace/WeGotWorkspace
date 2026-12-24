import { formatRelativeDay } from "@/lib/datetime/format-list-date";
import { isProjectCollection } from "@/lib/projects/project-match";
import type { Task, TaskAlert } from "@/lib/models/tasks-types";
import { parseDueDateValue, taskDueIsDateOnly } from "@/lib/models/task-fields";
import {
  INBOX_TASK_LIST_ID,
  isInboxTaskList,
  type TaskListIdentity,
} from "@/lib/models/task-lists";
import {
  PRIORITY_FILTER_SLUGS,
  isTaskPriorityNone,
  normalizeTaskPriority,
  priorityFromFilterSlug,
  type PriorityFilterSlug,
} from "@/tasks-core/src/tasks-priority";
import { normalizeTag } from "@/lib/tags/tag-rules";

export const TASK_WORKFLOW_STATUSES = [
  "needs-action",
  "in-process",
  "completed",
  "cancelled",
] as const;

export type TaskWorkflowStatus = (typeof TASK_WORKFLOW_STATUSES)[number];

/** Preserve optimistic fields when the create API response omits them. */
export function mergeCreatedTask(optimistic: Task, created: Task): Task {
  const createdDue = parseDueDateValue(created.due);
  return {
    ...optimistic,
    ...created,
    workflowStatus: created.workflowStatus ?? optimistic.workflowStatus,
    priority: isTaskPriorityNone(created.priority) ? optimistic.priority : created.priority,
    due: createdDue !== undefined ? created.due : optimistic.due,
    showWithoutTime:
      created.showWithoutTime !== undefined ? created.showWithoutTime : optimistic.showWithoutTime,
    timeZone: created.timeZone !== undefined ? created.timeZone : optimistic.timeZone,
    alerts: created.alerts !== undefined ? created.alerts : optimistic.alerts,
  };
}

function parseDueDate(task: Task): Date | null {
  return parseDueDateValue(task.due) ?? null;
}

function padDuePart(value: number): string {
  return String(value).padStart(2, "0");
}

export function dueDateToApiValue(date: Date): string {
  return `${date.getFullYear()}-${padDuePart(date.getMonth() + 1)}-${padDuePart(date.getDate())}`;
}

export function dueDateTimeToApiValue(date: Date): string {
  return `${dueDateToApiValue(date)}T${padDuePart(date.getHours())}:${padDuePart(date.getMinutes())}:${padDuePart(date.getSeconds())}`;
}

/**
 * Whether an edit sends `showWithoutTime`: whenever it sets a new due, or the
 * all-day flag of the same due changes. The API stores a due without the flag
 * as a time, so a date added to a task with no due would land at midnight (#1821).
 */
export function dueEditSendsShowWithoutTime(
  task: Pick<Task, "due" | "showWithoutTime">,
  nextDue: string | null,
  nextShowWithoutTime: boolean | undefined,
): boolean {
  if (!nextDue) return false;
  if (nextDue !== (task.due ?? null)) return true;
  return nextShowWithoutTime !== taskDueIsDateOnly(task.due, task.showWithoutTime);
}

export function dueTimeInputValue(date: Date): string {
  return `${padDuePart(date.getHours())}:${padDuePart(date.getMinutes())}`;
}

export function applyDueTime(date: Date, time: string): Date {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    Number.isFinite(hours) ? hours : 0,
    Number.isFinite(minutes) ? minutes : 0,
    0,
  );
}

export const DEFAULT_TASK_DUE_TIME = "09:00";

export type TaskDueFields = {
  due: string | null;
  showWithoutTime: boolean;
  timeZone: string | null;
};

/** Default composer due date for time-filter sidebar views; null for all other views. */
export function composerDefaultDueForView(view: string, now: Date = new Date()): string | null {
  const today = startOfLocalDay(now);
  if (view === "state:today") return dueDateToApiValue(today);
  if (view === "state:upcoming") {
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return dueDateToApiValue(tomorrow);
  }
  if (view === "state:overdue") {
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    return dueDateToApiValue(yesterday);
  }
  return null;
}

export function formatDueDateShort(date: Date): string {
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** The due day relative to today, for the list row ("Due tomorrow", "Due in 3 days"). */
export function formatTaskDueRelative(
  due: string | null | undefined,
  labels: { dueRelative: (when: string) => string },
  now: Date = new Date(),
): string | null {
  const date = parseDueDateValue(due);
  return date ? labels.dueRelative(formatRelativeDay(date, now, { capitalised: false })) : null;
}

export type TaskDueSeverity = "warn" | "error";

/**
 * How urgent the due day is: today warns, an earlier day is an error; none for a
 * done or undated task. Counts calendar days, as the Today and Overdue views do.
 */
export function taskDueSeverity(
  due: string | null | undefined,
  done: boolean,
  now: Date = new Date(),
): TaskDueSeverity | null {
  const date = parseDueDateValue(due);
  if (!date || done) return null;
  const day = startOfLocalDay(date).getTime();
  const today = startOfLocalDay(now).getTime();
  if (day < today) return "error";
  if (day === today) return "warn";
  return null;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function isCompleted(task: Task): boolean {
  return task.workflowStatus === "completed" || task.workflowStatus === "cancelled";
}

export const ASSIGNED_TO_ME_VIEW = "state:assigned-to-me";

/** One colleague's tasks: `assignee:<username>` (the sidebar's "Assigned to" section). */
export const ASSIGNEE_VIEW_PREFIX = "assignee:";

export function assigneeView(username: string): string {
  return `${ASSIGNEE_VIEW_PREFIX}${username}`;
}

export function isAssigneeView(view: string): boolean {
  return view.startsWith(ASSIGNEE_VIEW_PREFIX);
}

/** Who is looking: the "Assigned to me" view matches tasks on these (#2172). */
export type TaskViewer = {
  username?: string | null;
  email?: string | null;
};

/**
 * True when the viewer is an assignee: a participant with the id `u:<username>`,
 * or an `e:` attendee with the viewer's email (a native client wrote it before the
 * server knew the address). A `u:` id is someone's account, so it never matches by
 * email: a CalDAV line can name one account with another person's address. The
 * owner (ORGANIZER) is not an assignee.
 */
export function isTaskAssignedTo(task: Task, viewer: TaskViewer | undefined): boolean {
  const username = viewer?.username?.trim().toLowerCase();
  const email = viewer?.email?.trim().toLowerCase();
  if (!username && !email) return false;
  for (const [id, participant] of Object.entries(task.participants ?? {})) {
    if (!participant) continue;
    const key = id.toLowerCase();
    if (username && key === `u:${username}`) return true;
    if (key.startsWith("u:")) continue;
    const roles = participant.roles ?? [];
    const participantEmail = participant.email?.trim().toLowerCase();
    if (email && participantEmail === email && roles.includes("attendee")) return true;
  }
  return false;
}

/**
 * Aggregate views hide tasks from lists the user unchecked. A list view stays
 * unfiltered, and so do the "Assigned to" views: they show every task assigned to
 * that person in every list the viewer can see (#2172).
 */
export function filterTasksByHiddenLists(
  tasks: Task[],
  view: string,
  hiddenListIds: ReadonlySet<string>,
): Task[] {
  if (
    hiddenListIds.size === 0 ||
    view.startsWith("list:") ||
    view === ASSIGNED_TO_ME_VIEW ||
    isAssigneeView(view)
  )
    return tasks;
  return tasks.filter((task) => !hiddenListIds.has(task.taskListId));
}

export function filterTasksByView(tasks: Task[], view: string, viewer?: TaskViewer): Task[] {
  if (view.startsWith("tag:")) {
    const tag = normalizeTag(view.slice(4));
    return tasks.filter((task) => (task.categories ?? []).some((c) => normalizeTag(c) === tag));
  }

  if (view.startsWith("list:")) {
    const listId = view.slice(5);
    return tasks.filter((task) => task.taskListId === listId);
  }

  if (view.startsWith("priority:")) {
    const slug = view.slice(9);
    if (slug === "none") {
      return tasks.filter((task) => isTaskPriorityNone(task.priority));
    }
    const priority = priorityFromFilterSlug(slug);
    if (priority === null) return tasks;
    return tasks.filter((task) => normalizeTaskPriority(task.priority) === priority);
  }

  if (isAssigneeView(view)) {
    const username = view.slice(ASSIGNEE_VIEW_PREFIX.length);
    return tasks.filter((task) => isTaskAssignedTo(task, { username }));
  }

  if (!view.startsWith("state:")) {
    return tasks;
  }

  const state = view.slice(6);
  if (state === "all") return tasks;

  const today = startOfLocalDay(new Date());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (state === "needs-action") {
    return tasks.filter((task) => task.workflowStatus === "needs-action");
  }

  if (state === "in-process") {
    return tasks.filter((task) => task.workflowStatus === "in-process");
  }

  if (state === "completed") {
    return tasks.filter((task) => task.workflowStatus === "completed");
  }

  if (state === "cancelled") {
    return tasks.filter((task) => task.workflowStatus === "cancelled");
  }

  if (state === "today") {
    return tasks.filter((task) => {
      const due = parseDueDate(task);
      if (!due) return false;
      const dueDay = startOfLocalDay(due);
      return dueDay.getTime() <= today.getTime() && !isCompleted(task);
    });
  }

  if (state === "upcoming") {
    return tasks.filter((task) => {
      const due = parseDueDate(task);
      if (!due || isCompleted(task)) return false;
      return startOfLocalDay(due).getTime() >= tomorrow.getTime();
    });
  }

  if (view === ASSIGNED_TO_ME_VIEW) {
    // Every status: the header filter says which ones show (open work by default).
    return tasks.filter((task) => isTaskAssignedTo(task, viewer));
  }

  if (state === "overdue") {
    return tasks.filter((task) => {
      const due = parseDueDate(task);
      if (!due || isCompleted(task)) return false;
      return startOfLocalDay(due).getTime() < today.getTime();
    });
  }

  return tasks;
}

export function filterTasksBySearch(tasks: Task[], query: string): Task[] {
  const q = query.trim().toLowerCase();
  if (!q) return tasks;
  return tasks.filter((task) => {
    const title = task.title?.toLowerCase() ?? "";
    const description = task.description?.toLowerCase() ?? "";
    const tags = (task.categories ?? []).join(" ").toLowerCase();
    return title.includes(q) || description.includes(q) || tags.includes(q);
  });
}

/** The tags in use, once each ignoring case, A–Z. A tag keeps the spelling it was first seen in. */
export function collectTaskTags(tasks: readonly Task[]): string[] {
  const tags = new Map<string, string>();
  for (const task of tasks) {
    for (const tag of task.categories ?? []) {
      const key = normalizeTag(tag);
      if (key && !tags.has(key)) tags.set(key, tag.trim());
    }
  }
  return [...tags.values()].sort((a, b) => a.localeCompare(b));
}

export function isProtectedTaskList(list: TaskListIdentity): boolean {
  return isInboxTaskList(list);
}

export type TaskListWriteInfo = {
  id?: string;
  role?: string | null;
  isSharee?: boolean;
  isDefault?: boolean;
  scope?: "personal" | "group" | null;
  groupSlug?: string | null;
  projectId?: string | null;
  myRights?: { mayDelete?: boolean; mayShare?: boolean; mayRename?: boolean } | null;
};

/**
 * A Project's task list on the owner side (#818): its name, color and lifetime follow
 * the Project, so it has no edit pencil and no delete. A sharee keeps its own copy.
 */
export function isProjectOwnedTaskList(list?: TaskListWriteInfo): boolean {
  if (!list) return false;
  if (list.myRights?.mayRename === false) return true;
  return isProjectCollection(list) && list.isSharee !== true;
}

/**
 * Provisioned group home (e.g. Team / Administrators) — API `role: "group"` or
 * `id === group-{slug}`. Same lock as Notes / Calendar.
 */
export function isProvisionedGroupTaskList(list?: TaskListWriteInfo): boolean {
  if (!list) return false;
  if (list.role === "group") return true;
  const slug = list.groupSlug?.trim();
  return list.scope === "group" && Boolean(slug) && list.id === `group-${slug}`;
}

/**
 * Owner delete in the list dialog — same gate as Notes `canDeleteNotebook`.
 * Sharees use remove-shared; Inbox, `isDefault`, and provisioned group homes
 * cannot be destroyed (`myRights.mayDelete: false` on the API).
 */
export function canDeleteTaskList(list?: TaskListWriteInfo): boolean {
  const listId = list?.id;
  if (!listId) return false;
  if (list.isSharee === true) return false;
  if (
    isInboxTaskList({
      id: listId,
      role: list.role,
      isSharee: list.isSharee,
      isDefault: list.isDefault,
    })
  ) {
    return false;
  }
  if (list.isDefault) return false;
  if (isProjectCollection(list)) return false;
  if (isProvisionedGroupTaskList(list)) return false;
  if (list.myRights?.mayDelete === false) return false;
  return true;
}

export function canShareTaskList(list?: { myRights?: { mayShare?: boolean } | null }): boolean {
  return list?.myRights?.mayShare === true;
}

/**
 * Move Owner between personal and group (same options as create).
 * Inbox, default, provisioned group, and sharees stay locked. Moving a group
 * list out of its group needs the delete right (`myRights.mayDelete`).
 */
export function canChangeTaskListOwner(list?: TaskListWriteInfo): boolean {
  const listId = list?.id;
  if (!listId) return false;
  if (
    isInboxTaskList({
      id: listId,
      role: list.role,
      isSharee: list.isSharee,
      isDefault: list.isDefault,
    })
  ) {
    return false;
  }
  if (list.isDefault) return false;
  if (list.isSharee) return false;
  if (isProjectCollection(list)) return false;
  if (!canShareTaskList(list)) return false;
  if (list.scope === "group" && list.myRights?.mayDelete === false) return false;
  if (isProvisionedGroupTaskList(list)) return false;
  return true;
}

export function defaultTaskListId(taskLists: TaskListIdentity[], preferredId?: string): string {
  const owned = taskLists.filter((list) => !list.isSharee);
  if (preferredId && owned.some((list) => list.id === preferredId)) {
    return preferredId;
  }
  const inbox = taskLists.find(isInboxTaskList);
  if (inbox) return inbox.id;
  return owned.find((list) => list.isDefault)?.id ?? owned[0]?.id ?? INBOX_TASK_LIST_ID;
}

export function taskListName(
  listId: string | null | undefined,
  taskLists: { id: string; name: string }[],
): string {
  if (!listId) return "";
  return taskLists.find((list) => list.id === listId)?.name ?? listId;
}

/** Views where the header filter's status segment applies (not the status views themselves). */
export function shouldApplyCompletedTaskFilter(view: string): boolean {
  return !(
    view === "state:completed" ||
    view === "state:cancelled" ||
    view === "state:needs-action" ||
    view === "state:in-process"
  );
}

/** Open work only: completed and cancelled tasks stay out of the list until asked for. */
export const DEFAULT_TASK_STATUS_FILTER: ReadonlySet<TaskWorkflowStatus> = new Set([
  "needs-action",
  "in-process",
]);

/** The board shows the whole flow by default; only cancelled stays out until asked for. */
export const DEFAULT_BOARD_STATUS_FILTER: ReadonlySet<TaskWorkflowStatus> = new Set([
  "needs-action",
  "in-process",
  "completed",
]);

/** Every priority shows by default. */
export const DEFAULT_TASK_PRIORITY_FILTER: ReadonlySet<PriorityFilterSlug> = new Set(
  PRIORITY_FILTER_SLUGS,
);

export function filterTasksByStatus(
  tasks: Task[],
  allowed: ReadonlySet<TaskWorkflowStatus>,
): Task[] {
  return tasks.filter((task) =>
    allowed.has((task.workflowStatus ?? "needs-action") as TaskWorkflowStatus),
  );
}

export function filterTasksByPriorityFilter(
  tasks: Task[],
  allowed: ReadonlySet<PriorityFilterSlug>,
): Task[] {
  return tasks.filter((task) => {
    const priority = normalizeTaskPriority(task.priority);
    if (priority === null) return allowed.has("none");
    return PRIORITY_FILTER_SLUGS.some(
      (slug) => allowed.has(slug) && priorityFromFilterSlug(slug) === priority,
    );
  });
}

/** Views where a completed task would remain visible until explicitly hidden. */
export function shouldHideCompletedTaskAfterExit(view: string): boolean {
  if (view === "state:all") return true;
  if (
    view.startsWith("tag:") ||
    view.startsWith("list:") ||
    view.startsWith("priority:") ||
    isAssigneeView(view)
  )
    return true;
  return false;
}

export function buildDisplayTasks(
  tasks: Task[],
  visibleTasks: Task[],
  exitingTaskIds: ReadonlySet<string>,
  hiddenTaskIds: ReadonlySet<string>,
): Task[] {
  const visibleIds = new Set(visibleTasks.map((task) => task.id));
  const displayIds = new Set<string>();
  for (const task of visibleTasks) {
    if (!hiddenTaskIds.has(task.id)) displayIds.add(task.id);
  }
  for (const taskId of exitingTaskIds) {
    if (visibleIds.has(taskId) || tasks.some((task) => task.id === taskId)) {
      displayIds.add(taskId);
    }
  }
  return tasks.filter((task) => displayIds.has(task.id));
}

export function formatTaskDue(task: Task): string | null {
  const due = parseDueDate(task);
  if (!due) return null;
  return due.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: task.showWithoutTime ? undefined : "numeric",
    minute: task.showWithoutTime ? undefined : "2-digit",
  });
}

export function statusLabel(
  status: string | null | undefined,
  labels: {
    statusNeedsAction: string;
    statusInProcess: string;
    statusCompleted: string;
    statusCancelled: string;
  },
): string {
  switch (status) {
    case "needs-action":
      return labels.statusNeedsAction;
    case "in-process":
      return labels.statusInProcess;
    case "completed":
      return labels.statusCompleted;
    case "cancelled":
      return labels.statusCancelled;
    default:
      return labels.statusNeedsAction;
  }
}

export function taskAlertsFromList(alerts: TaskAlert[] | null): Task["alerts"] | undefined {
  if (!alerts || alerts.length === 0) return undefined;
  const map: Record<string, TaskAlert> = {};
  alerts.forEach((alert, index) => {
    map[`alert${index + 1}`] = alert;
  });
  return map;
}

export function taskAlertsEqual(
  a: Task["alerts"] | null | undefined,
  b: Task["alerts"] | null | undefined,
): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function offsetReminderAlert(offset: string): TaskAlert {
  return {
    "@type": "Alert",
    trigger: {
      "@type": "OffsetTrigger",
      offset,
      relativeTo: "end",
    },
    action: "display",
  };
}

export function absoluteReminderAlert(when: string): TaskAlert {
  return {
    "@type": "Alert",
    trigger: {
      "@type": "AbsoluteTrigger",
      when,
    },
    action: "display",
  };
}
