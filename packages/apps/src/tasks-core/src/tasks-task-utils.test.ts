import { describe, expect, it } from "vitest";
import {
  dueEditSendsShowWithoutTime,
  canChangeTaskListOwner,
  canDeleteTaskList,
  composerDefaultDueForView,
  defaultTaskListId,
  dueDateTimeToApiValue,
  dueDateToApiValue,
  ASSIGNED_TO_ME_VIEW,
  filterTasksByHiddenLists,
  filterTasksByView,
  isTaskAssignedTo,
  taskDueSeverity,
  isProtectedTaskList,
  mergeCreatedTask,
  offsetReminderAlert,
  taskAlertsEqual,
  taskAlertsFromList,
  assigneeView,
  isAssigneeView,
} from "./tasks-task-utils";
import { assigneePeopleOfTasks } from "./tasks-assignees";
import { INBOX_TASK_LIST_ID } from "@/lib/models/task-lists";
import { parseDueDateValue, taskDueIsDateOnly } from "@/lib/models/task-fields";
import type { Task } from "@/lib/models/tasks-types";

const sampleTasks: Task[] = [
  {
    "@type": "Task",
    id: "t1",
    taskListId: "default",
    uid: "u1",
    title: "High priority",
    priority: 1,
    isDraft: false,
    sortOrder: 0,
    categories: [],
  },
  {
    "@type": "Task",
    id: "t2",
    taskListId: "default",
    uid: "u2",
    title: "Medium priority",
    priority: 5,
    isDraft: false,
    sortOrder: 1,
    categories: [],
  },
  {
    "@type": "Task",
    id: "t3",
    taskListId: "default",
    uid: "u3",
    title: "No priority",
    priority: null,
    isDraft: false,
    sortOrder: 2,
    categories: [],
  },
];

describe("tasks-task-utils", () => {
  it("isProtectedTaskList guards only owned inbox lists", () => {
    expect(isProtectedTaskList({ id: "inbox", role: "inbox" })).toBe(true);
    expect(isProtectedTaskList({ id: "tl-inbox-uuid", role: "inbox" })).toBe(true);
    expect(isProtectedTaskList({ id: "tasks-home", role: "home" })).toBe(false);
    expect(isProtectedTaskList({ id: "tasks-work", role: "work" })).toBe(false);
    expect(isProtectedTaskList({ id: "group-team", role: "group" })).toBe(false);
    expect(isProtectedTaskList({ id: "custom", role: null })).toBe(false);
  });

  it("defaultTaskListId prefers inbox over other lists", () => {
    expect(
      defaultTaskListId([
        { id: "work", isDefault: false },
        { id: INBOX_TASK_LIST_ID, role: "inbox", isDefault: true },
      ]),
    ).toBe(INBOX_TASK_LIST_ID);
  });

  it("defaultTaskListId picks the one Inbox-role list a new user has, whatever its name", () => {
    expect(
      defaultTaskListId([{ id: "tasks-inbox", role: "inbox", isDefault: true, isSharee: false }]),
    ).toBe("tasks-inbox");
  });

  it("defaultTaskListId ignores a shared Inbox even when named Inbox", () => {
    expect(
      defaultTaskListId([
        {
          id: "shared-inbox",
          role: "inbox",
          isSharee: true,
          isDefault: true,
        },
        { id: "inbox", role: "inbox", isDefault: true, isSharee: false },
      ]),
    ).toBe("inbox");
  });

  it("defaultTaskListId falls back to isDefault then first list", () => {
    expect(
      defaultTaskListId([
        { id: "work", isDefault: false },
        { id: "personal", isDefault: true },
      ]),
    ).toBe("personal");
    expect(defaultTaskListId([{ id: "work", isDefault: false }])).toBe("work");
    expect(defaultTaskListId([])).toBe(INBOX_TASK_LIST_ID);
    expect(
      defaultTaskListId(
        [
          { id: "work", isDefault: false },
          { id: INBOX_TASK_LIST_ID, role: "inbox", isDefault: true },
        ],
        "work",
      ),
    ).toBe("work");
    expect(defaultTaskListId([{ id: "work", isDefault: false, isSharee: true }], "work")).toBe(
      INBOX_TASK_LIST_ID,
    );
  });

  it("filterTasksByHiddenLists drops hidden lists except on a list view", () => {
    const hidden = new Set(["default"]);
    expect(filterTasksByHiddenLists(sampleTasks, "state:all", hidden)).toEqual([]);
    expect(filterTasksByHiddenLists(sampleTasks, "priority:none", hidden)).toEqual([]);
    expect(
      filterTasksByHiddenLists(sampleTasks, "list:default", hidden).map((task) => task.id),
    ).toEqual(["t1", "t2", "t3"]);
  });

  it("filterTasksByView filters by priority slug", () => {
    expect(filterTasksByView(sampleTasks, "priority:high").map((task) => task.id)).toEqual(["t1"]);
    expect(filterTasksByView(sampleTasks, "priority:medium").map((task) => task.id)).toEqual([
      "t2",
    ]);
    expect(filterTasksByView(sampleTasks, "priority:low")).toEqual([]);
    expect(filterTasksByView(sampleTasks, "priority:none").map((task) => task.id)).toEqual(["t3"]);
  });

  it("filterTasksByView matches legacy inverted API priority values", () => {
    const legacyHigh = { ...sampleTasks[0], id: "legacy-high", priority: 10 };
    expect(filterTasksByView([legacyHigh], "priority:high").map((task) => task.id)).toEqual([
      "legacy-high",
    ]);
  });

  it("mergeCreatedTask keeps optimistic priority when API response omits it", () => {
    const optimistic = {
      ...sampleTasks[0],
      id: "pending-1",
      priority: 1,
      workflowStatus: "in-process" as const,
    };
    const created = {
      ...sampleTasks[0],
      id: "task-created",
      priority: null,
      workflowStatus: undefined,
    };

    expect(mergeCreatedTask(optimistic, created)).toMatchObject({
      id: "task-created",
      priority: 1,
      workflowStatus: "in-process",
    });
  });

  it("mergeCreatedTask uses API priority when response includes it", () => {
    const optimistic = {
      ...sampleTasks[0],
      id: "pending-1",
      priority: 1,
    };
    const created = {
      ...sampleTasks[0],
      id: "task-created",
      priority: 5,
    };

    expect(mergeCreatedTask(optimistic, created).priority).toBe(5);
  });

  it("mergeCreatedTask keeps optimistic due when API response omits it", () => {
    const optimisticDue = "2026-07-08T00:00:00";
    const optimistic = {
      ...sampleTasks[0],
      id: "pending-1",
      due: optimisticDue,
      priority: 1,
    };
    const created = {
      ...sampleTasks[0],
      id: "task-created",
      due: null,
      priority: null,
    };

    expect(mergeCreatedTask(optimistic, created)).toMatchObject({
      id: "task-created",
      due: optimisticDue,
      priority: 1,
    });
  });

  it("mergeCreatedTask uses API due when response includes it", () => {
    const optimistic = {
      ...sampleTasks[0],
      id: "pending-1",
      due: "2026-07-08T00:00:00",
    };
    const created = {
      ...sampleTasks[0],
      id: "task-created",
      due: "2026-07-15T00:00:00",
    };

    expect(mergeCreatedTask(optimistic, created).due).toBe("2026-07-15T00:00:00");
  });

  it("warns for a due today and errors for an earlier day, unless done", () => {
    const now = new Date(2026, 6, 8, 12, 0, 0);

    expect(taskDueSeverity("2026-07-08", false, now)).toBe("warn");
    expect(taskDueSeverity("2026-07-08T09:00:00", false, now)).toBe("warn");
    expect(taskDueSeverity("2026-07-07T23:59:00", false, now)).toBe("error");
    expect(taskDueSeverity("2026-06-01", false, now)).toBe("error");
    expect(taskDueSeverity("2026-07-09", false, now)).toBeNull();
    expect(taskDueSeverity("2026-07-07", true, now)).toBeNull();
    expect(taskDueSeverity(null, false, now)).toBeNull();
  });

  it("treats empty and missing alerts as equal and distinguishes maps", () => {
    const thirty = taskAlertsFromList([offsetReminderAlert("-PT30M")]);
    expect(taskAlertsEqual(undefined, null)).toBe(true);
    expect(taskAlertsEqual(thirty, thirty)).toBe(true);
    expect(taskAlertsEqual(thirty, taskAlertsFromList([offsetReminderAlert("-PT1H")]))).toBe(false);
  });

  it("returns composer default due dates for time-filter views", () => {
    const now = new Date(2026, 6, 8, 12, 0, 0);

    expect(composerDefaultDueForView("state:today", now)).toBe("2026-07-08");
    expect(composerDefaultDueForView("state:upcoming", now)).toBe("2026-07-09");
    expect(composerDefaultDueForView("state:overdue", now)).toBe("2026-07-07");
    expect(composerDefaultDueForView("state:all", now)).toBeNull();
  });

  it("round-trips date-only and timed due values without UTC day shift", () => {
    expect(dueDateToApiValue(new Date(2026, 6, 8, 15, 45, 0))).toBe("2026-07-08");
    expect(dueDateTimeToApiValue(new Date(2026, 6, 8, 15, 45, 0))).toBe("2026-07-08T15:45:00");

    const dateOnly = parseDueDateValue("2026-07-08");
    expect(dateOnly?.getFullYear()).toBe(2026);
    expect(dateOnly?.getMonth()).toBe(6);
    expect(dateOnly?.getDate()).toBe(8);

    const timed = parseDueDateValue("2026-07-08T15:45:00");
    expect(timed?.getHours()).toBe(15);
    expect(timed?.getMinutes()).toBe(45);

    expect(taskDueIsDateOnly("2026-07-08", true)).toBe(true);
    expect(taskDueIsDateOnly("2026-07-08T15:45:00", true)).toBe(true);
    expect(taskDueIsDateOnly("2026-07-08T15:45:00", false)).toBe(false);
    expect(taskDueIsDateOnly("2026-07-08T15:45:00", undefined)).toBe(false);
    expect(taskDueIsDateOnly("2026-07-08", undefined)).toBe(true);
  });

  it("canChangeTaskListOwner allows personal owners and user-created group lists", () => {
    expect(
      canChangeTaskListOwner({
        id: "work",
        myRights: { mayShare: true },
      }),
    ).toBe(true);
    expect(
      canChangeTaskListOwner({
        id: "roadmap",
        scope: "group",
        groupSlug: "team",
        myRights: { mayShare: true },
      }),
    ).toBe(true);
  });

  it("canChangeTaskListOwner locks a group list for members without the delete right", () => {
    const group = { id: "roadmap", scope: "group" as const, groupSlug: "team" };
    expect(
      canChangeTaskListOwner({ ...group, myRights: { mayShare: true, mayDelete: false } }),
    ).toBe(false);
    expect(
      canChangeTaskListOwner({ ...group, myRights: { mayShare: true, mayDelete: true } }),
    ).toBe(true);
    expect(
      canChangeTaskListOwner({
        id: "work",
        scope: "personal",
        myRights: { mayShare: true, mayDelete: false },
      }),
    ).toBe(true);
  });

  it("canDeleteTaskList allows owned custom lists including home and work roles", () => {
    expect(canDeleteTaskList({ id: "work", isDefault: false, isSharee: false })).toBe(true);
    expect(
      canDeleteTaskList({
        id: "tasks-home",
        role: "home",
        isDefault: false,
        myRights: { mayDelete: true },
      }),
    ).toBe(true);
    expect(
      canDeleteTaskList({
        id: "tasks-work",
        role: "work",
        isDefault: false,
        myRights: { mayDelete: true },
      }),
    ).toBe(true);
  });

  it("canDeleteTaskList hides owner delete for inbox, default, group home, sharee, and mayDelete false", () => {
    expect(
      canDeleteTaskList({
        id: "inbox",
        role: "inbox",
        isDefault: true,
        myRights: { mayDelete: true },
      }),
    ).toBe(false);
    expect(canDeleteTaskList({ id: "tasks-inbox", isDefault: false })).toBe(false);
    expect(canDeleteTaskList({ id: "work", isDefault: true })).toBe(false);
    expect(
      canDeleteTaskList({
        id: "group-team",
        role: "group",
        scope: "group",
        groupSlug: "team",
        myRights: { mayDelete: false },
      }),
    ).toBe(false);
    expect(canDeleteTaskList({ id: "shared", isSharee: true, myRights: { mayDelete: true } })).toBe(
      false,
    );
    expect(canDeleteTaskList({ id: "locked", myRights: { mayDelete: false } })).toBe(false);
    expect(canDeleteTaskList()).toBe(false);
  });

  it("canChangeTaskListOwner locks inbox, default, provisioned group, and sharees", () => {
    expect(
      canChangeTaskListOwner({
        id: "inbox",
        role: "inbox",
        isDefault: true,
        myRights: { mayShare: true },
      }),
    ).toBe(false);
    expect(
      canChangeTaskListOwner({
        id: "work",
        isDefault: true,
        myRights: { mayShare: true },
      }),
    ).toBe(false);
    expect(
      canChangeTaskListOwner({
        id: "group-team",
        scope: "group",
        groupSlug: "team",
        myRights: { mayShare: true },
      }),
    ).toBe(false);
    expect(
      canChangeTaskListOwner({
        id: "shared-inbox",
        isSharee: true,
        myRights: { mayShare: false },
      }),
    ).toBe(false);
  });
});

describe("dueEditSendsShowWithoutTime (#1821)", () => {
  it("sends the all-day flag with a due added to a task without one", () => {
    expect(dueEditSendsShowWithoutTime({ due: null }, "2026-11-08", true)).toBe(true);
  });

  it("sends it when the due changes, and when only the flag changes", () => {
    const allDay = { due: "2026-11-08", showWithoutTime: true };
    expect(dueEditSendsShowWithoutTime(allDay, "2026-11-09", true)).toBe(true);
    expect(dueEditSendsShowWithoutTime(allDay, "2026-11-08", false)).toBe(true);
  });

  it("leaves it out when the due and the flag stay, or there is no due", () => {
    expect(
      dueEditSendsShowWithoutTime({ due: "2026-11-08", showWithoutTime: true }, "2026-11-08", true),
    ).toBe(false);
    expect(dueEditSendsShowWithoutTime({ due: "2026-11-08" }, null, undefined)).toBe(false);
  });
});

describe("Assigned to me (#2172)", () => {
  const me = { username: "alice", email: "Alice@Example.test" };
  const base = {
    "@type": "Task" as const,
    isDraft: false,
    sortOrder: 0,
    categories: [],
  };
  const tasks: Task[] = [
    {
      ...base,
      id: "by-id",
      uid: "a",
      taskListId: "groceries",
      title: "Assigned by id",
      participants: { "u:alice": { "@type": "Participant", roles: ["attendee"] } },
    },
    {
      ...base,
      id: "by-email",
      uid: "b",
      taskListId: "hidden-list",
      title: "Assigned by a native client",
      participants: {
        "e:alice@example.test": {
          "@type": "Participant",
          email: "alice@example.test",
          roles: ["attendee"],
        },
      },
    },
    {
      ...base,
      id: "done",
      uid: "c",
      taskListId: "groceries",
      title: "Done",
      workflowStatus: "completed",
      participants: { "u:alice": { "@type": "Participant", roles: ["attendee"] } },
    },
    {
      ...base,
      id: "cancelled",
      uid: "d",
      taskListId: "groceries",
      title: "Cancelled",
      workflowStatus: "cancelled",
      participants: { "u:alice": { "@type": "Participant", roles: ["attendee"] } },
    },
    {
      ...base,
      id: "owner-only",
      uid: "e",
      taskListId: "groceries",
      title: "Alice is only the organizer",
      participants: {
        org: { "@type": "Participant", email: "alice@example.test", roles: ["owner"] },
      },
    },
    {
      ...base,
      id: "someone-else",
      uid: "f",
      taskListId: "groceries",
      title: "Bob's",
      participants: { "u:bob": { "@type": "Participant", roles: ["attendee"] } },
    },
    { ...base, id: "nobody", uid: "g", taskListId: "groceries", title: "Unassigned" },
  ];

  it("keeps tasks assigned by id or by attendee email, whatever their status", () => {
    // The header filter, not the view, decides whether completed and cancelled show.
    expect(filterTasksByView(tasks, ASSIGNED_TO_ME_VIEW, me).map((task) => task.id)).toEqual([
      "by-id",
      "by-email",
      "done",
      "cancelled",
    ]);
  });

  it("opens one colleague's tasks in an assignee view", () => {
    expect(filterTasksByView(tasks, assigneeView("bob")).map((task) => task.id)).toEqual([
      "someone-else",
    ]);
    expect(isAssigneeView(assigneeView("bob"))).toBe(true);
    expect(isAssigneeView(ASSIGNED_TO_ME_VIEW)).toBe(false);
  });

  it("lists the colleagues the visible tasks are assigned to, without the viewer", () => {
    const people = assigneePeopleOfTasks(
      [
        ...tasks,
        {
          participants: {
            "u:carol": { "@type": "Participant", name: "Carol", roles: ["attendee"] },
            "e:guest@elsewhere.test": { "@type": "Participant", roles: ["attendee"] },
          },
        },
      ],
      "alice",
    );
    expect(people.map((person) => person.username)).toEqual(["bob", "carol"]);
  });

  it("never matches someone else's account by email", () => {
    // A CalDAV line can name mallory's account with alice's address.
    const spoofed: Task = {
      ...tasks[0]!,
      id: "spoofed",
      participants: {
        "u:mallory": {
          "@type": "Participant",
          name: "Alice",
          email: "alice@example.test",
          roles: ["attendee"],
        },
      },
    };
    expect(isTaskAssignedTo(spoofed, me)).toBe(false);
  });

  it("matches nothing without a viewer", () => {
    expect(filterTasksByView(tasks, ASSIGNED_TO_ME_VIEW)).toEqual([]);
    expect(isTaskAssignedTo(tasks[0], { username: "", email: "" })).toBe(false);
  });

  it("ignores lists hidden in the sidebar", () => {
    const visible = filterTasksByHiddenLists(
      filterTasksByView(tasks, ASSIGNED_TO_ME_VIEW, me),
      ASSIGNED_TO_ME_VIEW,
      new Set(["hidden-list"]),
    );
    expect(visible.map((task) => task.id)).toContain("by-email");
  });
});
