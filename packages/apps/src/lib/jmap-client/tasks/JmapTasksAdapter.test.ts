import { describe, expect, it } from "vitest";
import type { Task, TaskCreate, TaskList, TaskPatch } from "@/lib/models/tasks-types";
import {
  setErrorStatus,
  taskCreateToJmap,
  taskFromJmap,
  taskListCreateToJmap,
  taskListFromJmap,
  taskListPatchToJmap,
  taskMoveToJmap,
  taskPatchToJmap,
} from "./JmapTasksAdapter.js";
import type { JmapTask, JmapTaskList } from "./types.js";

const jmapTask: JmapTask = {
  "@type": "Task",
  id: "t1",
  uid: "urn:uuid:t1",
  taskListIds: { inbox: true },
  title: "Buy milk",
  description: "Oat",
  due: "2026-12-30T09:00:00",
  showWithoutTime: false,
  timeZone: "Europe/Amsterdam",
  progress: "in-process",
  percentComplete: 40,
  priority: 1,
  isDraft: false,
  sortOrder: 3,
  keywords: { home: true, errands: true },
  useDefaultAlerts: false,
  alerts: { a1: { "@type": "Alert", trigger: { "@type": "OffsetTrigger", offset: "-PT15M" } } },
  participants: { "u:bob": { "@type": "Participant", roles: { attendee: true } } },
  relatedTo: { "urn:uuid:parent": { "@type": "Relation", relation: { parent: true } } },
  recurrenceOverrides: {
    "2026-12-31T09:00:00": {
      progress: "completed",
      percentComplete: 100,
      keywords: { done: true },
    },
  },
  created: "2026-12-01T10:00:00Z",
  updated: "2026-12-02T10:00:00Z",
  "wgw:etag": '"e7"',
};

describe("JmapTasksAdapter: Task inbound", () => {
  it("maps every renamed field to the app's model and keeps the rest", () => {
    const task = taskFromJmap(jmapTask) as Task & Record<string, unknown>;
    expect(task.taskListId).toBe("inbox");
    expect(task.workflowStatus).toBe("in-process");
    expect(task.progress).toBe(40);
    expect(task.categories).toEqual(["home", "errands"]);
    expect(task.etag).toBe('"e7"');
    for (const gone of [
      "taskListIds",
      "percentComplete",
      "keywords",
      "useDefaultAlerts",
      "wgw:etag",
    ]) {
      expect(task).not.toHaveProperty(gone);
    }
    // Untouched fields pass through.
    for (const kept of [
      "uid",
      "title",
      "due",
      "timeZone",
      "alerts",
      "participants",
      "relatedTo",
      "sortOrder",
      "created",
      "updated",
    ]) {
      expect(task[kept]).toEqual(jmapTask[kept]);
    }
    expect(task.recurrenceOverrides?.["2026-12-31T09:00:00"]).toEqual({
      workflowStatus: "completed",
      progress: 100,
      categories: ["done"],
    });
  });

  it("reads failed as cancelled and no keywords as no tags", () => {
    const task = taskFromJmap({ ...jmapTask, progress: "failed", keywords: null });
    expect(task.workflowStatus).toBe("cancelled");
    expect(task.categories).toEqual([]);
  });
});

describe("JmapTasksAdapter: Task outbound", () => {
  it("maps a REST-era queued create (taskListIds and the -06 fields) to the -07 shape", () => {
    const body = {
      taskListIds: { work: true },
      uid: "urn:uuid:new",
      title: "Write report",
      workflowStatus: "pending",
      progress: 10,
      categories: ["q4"],
      etag: '"stale"',
      icsProps: { "X-FOO": "bar" },
    } as unknown as TaskCreate;
    expect(taskCreateToJmap(body)).toEqual({
      taskListIds: { work: true },
      uid: "urn:uuid:new",
      title: "Write report",
      progress: "needs-action",
      percentComplete: 10,
      keywords: { q4: true },
    });
  });

  it("sends a participants patch as one pointer per id", () => {
    const bob = { "@type": "Participant", roles: { attendee: true } };
    expect(
      taskPatchToJmap({ participants: { "u:bob": bob, "t:a/b": null } } as unknown as TaskPatch),
    ).toEqual({ "participants/u:bob": bob, "participants/t:a~1b": null });
  });

  it("adds an assignee without naming, and so without dropping, the ones already there", () => {
    const carol = { "@type": "Participant", roles: { attendee: true } };
    const patch = taskPatchToJmap({ participants: { "u:carol": carol } } as unknown as TaskPatch);
    expect(patch).toEqual({ "participants/u:carol": carol });
    expect(patch).not.toHaveProperty("participants");
  });

  it("sends a queued old-form recurrence rule in the RFC 8984 form, without the legacy copy (#3145)", () => {
    const patch = taskPatchToJmap({
      recurrenceRules: [
        { "@type": "RecurrenceRule", frequency: "monthly", byDay: ["-1FR"], byMonth: [3] },
      ],
      recurrenceRulesLegacy: [{ frequency: "monthly", byDay: ["-1FR"] }],
    } as unknown as TaskPatch);
    expect(patch).toEqual({
      recurrenceRules: [
        {
          "@type": "RecurrenceRule",
          frequency: "monthly",
          byDay: [{ "@type": "NDay", day: "fr", nthOfPeriod: -1 }],
          byMonth: ["3"],
        },
      ],
    });
  });

  it("builds taskListIds from an app task's taskListId", () => {
    const create = taskCreateToJmap({ ...taskFromJmap(jmapTask), id: "local-x" } as Task);
    expect(create.taskListIds).toEqual({ inbox: true });
    expect(create).not.toHaveProperty("id");
    expect(create).not.toHaveProperty("taskListId");
    expect(create).not.toHaveProperty("etag");
  });

  it("maps a REST-era queued patch, clearing tags with keywords null", () => {
    const patch = {
      title: "Renamed",
      workflowStatus: "completed",
      progress: 100,
      categories: [],
      recurrenceOverrides: { r1: { workflowStatus: "cancelled" } },
    } as unknown as TaskPatch;
    expect(taskPatchToJmap(patch)).toEqual({
      title: "Renamed",
      progress: "completed",
      percentComplete: 100,
      keywords: null,
      recurrenceOverrides: { r1: { progress: "cancelled" } },
    });
  });

  it("a move is a patch of taskListIds only", () => {
    expect(taskMoveToJmap("work")).toEqual({ taskListIds: { work: true } });
  });
});

const jmapList: JmapTaskList = {
  id: "group-design",
  name: "Design",
  description: null,
  color: "#336699",
  sortOrder: 2,
  isSubscribed: true,
  isVisible: true,
  isDefault: false,
  timeZone: null,
  defaultAlertsWithTime: null,
  defaultAlertsWithoutTime: null,
  shareWith: {
    bob: {
      mayReadItems: true,
      mayWrite: true,
      mayUpdatePrivate: true,
      mayShare: false,
      mayDelete: false,
    },
  },
  myRights: {
    mayReadItems: true,
    mayWrite: false,
    mayUpdatePrivate: false,
    mayShare: true,
    mayDelete: true,
  },
  "wgw:role": "group",
  "wgw:scope": "group",
  "wgw:groupSlug": "design",
  "wgw:projectId": "p1",
  "wgw:isSharee": false,
  "wgw:mayRename": false,
};

describe("JmapTasksAdapter: TaskList", () => {
  it("maps rights to an explicit mayWriteAll and the wgw: fields to their names", () => {
    const list = taskListFromJmap(jmapList) as TaskList;
    expect(list).toMatchObject({
      id: "group-design",
      name: "Design",
      color: "#336699",
      sortOrder: 2,
      isDefault: false,
      isSubscribed: true,
      role: "group",
      scope: "group",
      groupSlug: "design",
      projectId: "p1",
      isSharee: false,
    });
    expect(list.myRights).toEqual({
      mayReadItems: true,
      mayWriteAll: false,
      mayWriteOwn: false,
      mayUpdatePrivate: false,
      mayRSVP: false,
      mayAdmin: false,
      mayDelete: true,
      mayShare: true,
      mayRename: false,
    });
    expect(list.shareWith).toEqual({
      bob: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false },
    });
  });

  it("never leaves mayWriteAll missing, even without myRights", () => {
    const list = taskListFromJmap({ id: "x", name: "X" });
    expect(list.myRights.mayWriteAll).toBe(false);
    expect(list.scope).toBe("personal");
    expect(list.shareWith).toBeNull();
  });

  it("maps a queued list create", () => {
    expect(taskListCreateToJmap({ name: "Team", color: "#fff", groupSlug: "design" })).toEqual({
      name: "Team",
      color: "#fff",
      "wgw:groupSlug": "design",
    });
  });

  it("sends each share grant as its own pointer, in the -07 rights form", () => {
    expect(
      taskListPatchToJmap({
        name: "Renamed",
        groupSlug: null,
        shareWith: {
          bob: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false },
          "groups/ops": null,
        },
      }),
    ).toEqual({
      name: "Renamed",
      "wgw:groupSlug": null,
      "shareWith/bob": {
        mayReadItems: true,
        mayWrite: true,
        mayUpdatePrivate: true,
        mayShare: false,
        mayDelete: false,
      },
      "shareWith/groups~1ops": null,
    });
    expect(taskListPatchToJmap({ shareWith: null })).toEqual({ shareWith: null });
  });
});

describe("JmapTasksAdapter: SetErrors", () => {
  it.each([
    ["wgw:etagMismatch", 412, "precondition_failed"],
    ["notFound", 404, "not_found"],
    ["forbidden", 403, "forbidden"],
    ["invalidParticipant", 422, "invalid_participant"],
    ["taskListHasTask", 409, "taskListHasContents"],
    ["invalidProperties", 400, "invalidProperties"],
  ])("%s is the REST status the outbox knows", (type, status, code) => {
    expect(setErrorStatus({ type })).toEqual({ status, code });
  });
});
