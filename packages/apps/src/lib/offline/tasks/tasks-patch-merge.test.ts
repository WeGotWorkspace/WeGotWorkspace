import { describe, expect, it } from "vitest";
import type { Task, TaskPatch } from "@/lib/models/tasks-types";
import {
  applyTaskPatch,
  coalesceTaskPatches,
  taskCreateFromTask,
  withExplicitAlertsClear,
} from "@/lib/offline/tasks/tasks-patch-merge";
import { offsetReminderAlert, taskAlertsFromList } from "@/tasks-core/src/tasks-task-utils";

function taskWithAlert(): Task {
  return {
    "@type": "Task",
    id: "task-1",
    taskListId: "inbox",
    uid: "urn:uuid:task-1",
    title: "Reminded",
    isDraft: false,
    sortOrder: 0,
    categories: [],
    alerts: taskAlertsFromList([offsetReminderAlert("-PT30M")]),
  };
}

describe("applyTaskPatch", () => {
  it("maps alerts null to an omitted reminder on Task", () => {
    const merged = applyTaskPatch(taskWithAlert(), { alerts: null } as TaskPatch);

    expect(merged.alerts).toBeUndefined();
    expect("alerts" in merged).toBe(false);
  });

  it("replaces alerts when the patch sends a new map", () => {
    const next = taskAlertsFromList([offsetReminderAlert("-PT1H")]);
    const merged = applyTaskPatch(taskWithAlert(), { alerts: next });

    expect(merged.alerts).toEqual(next);
  });

  it("removes one alert sent as null and keeps the others, as the API does", () => {
    const task = {
      ...taskWithAlert(),
      alerts: taskAlertsFromList([offsetReminderAlert("-PT30M"), offsetReminderAlert("-P1D")]),
    };
    const merged = applyTaskPatch(task, { alerts: { alert1: null } });

    expect(merged.alerts).toEqual({ alert2: offsetReminderAlert("-P1D") });
  });
});

describe("coalesceTaskPatches", () => {
  it("lets a later alerts null win", () => {
    const first: TaskPatch = { alerts: taskAlertsFromList([offsetReminderAlert("-PT30M")]) };
    const coalesced = coalesceTaskPatches(first, { alerts: null } as TaskPatch);

    expect(coalesced.alerts).toBeNull();
  });

  it("merges two alert maps id by id, the later winning", () => {
    const coalesced = coalesceTaskPatches(
      { alerts: { alert1: offsetReminderAlert("-PT30M"), alert2: offsetReminderAlert("-P1D") } },
      { alerts: { alert1: null } },
    );

    expect(coalesced.alerts).toEqual({ alert1: null, alert2: offsetReminderAlert("-P1D") });
  });
});

describe("withExplicitAlertsClear", () => {
  it("keeps a cleared alarm gone when a new one is queued after it (offline)", () => {
    const server = {
      ...taskWithAlert(),
      alerts: taskAlertsFromList([offsetReminderAlert("-PT30M"), offsetReminderAlert("-P1D")]),
    };
    // Offline: remove both alarms, then add one. Each patch is queued against the cache.
    const clear = withExplicitAlertsClear({ alerts: null } as TaskPatch, server);
    const cleared = applyTaskPatch(server, clear);
    const added: TaskPatch = { alerts: { alert1: offsetReminderAlert("-PT1H") } };
    const queued = coalesceTaskPatches(
      clear,
      withExplicitAlertsClear(added, applyTaskPatch(cleared, added)),
    );

    // The server merges per id: only the new alarm is left.
    expect(applyTaskPatch(server, queued).alerts).toEqual({
      alert1: offsetReminderAlert("-PT1H"),
    });
  });

  it("leaves a clear of a task without alarms, and other patches, as they are", () => {
    const bare = { ...taskWithAlert(), alerts: undefined };
    expect(withExplicitAlertsClear({ alerts: null } as TaskPatch, bare)).toEqual({ alerts: null });
    const patch: TaskPatch = { title: "x" };
    expect(withExplicitAlertsClear(patch, taskWithAlert())).toBe(patch);
  });
});

describe("participants merge per id (#2172)", () => {
  const attendee = { "@type": "Participant" as const, roles: ["attendee"] };
  const base: Task = { ...taskWithAlert(), alerts: undefined };

  it("coalesces participants per id like alerts", () => {
    const coalesced = coalesceTaskPatches(
      { participants: { "u:bob": attendee } },
      { participants: { "u:carol": attendee } },
    );

    expect(coalesced.participants).toEqual({ "u:bob": attendee, "u:carol": attendee });
  });

  it("coalesces an assign then an unassign into a null entry", () => {
    const coalesced = coalesceTaskPatches(
      { participants: { "u:bob": attendee, "u:carol": attendee } },
      { participants: { "u:bob": null } },
    );

    expect(coalesced.participants).toEqual({ "u:bob": null, "u:carol": attendee });
  });

  it("keeps the optimistic task free of null entries", () => {
    const assigned = applyTaskPatch(base, { participants: { "u:bob": attendee } });
    const both = applyTaskPatch(assigned, { participants: { "u:carol": attendee } });
    expect(both.participants).toEqual({ "u:bob": attendee, "u:carol": attendee });

    const unassigned = applyTaskPatch(both, { participants: { "u:bob": null } });
    expect(unassigned.participants).toEqual({ "u:carol": attendee });

    const empty = applyTaskPatch(unassigned, { participants: { "u:carol": null } });
    expect("participants" in empty).toBe(false);
  });
});

describe("taskCreateFromTask (#3145)", () => {
  it("writes recurrence in the RFC 8984 form and never the legacy copy", () => {
    const cached = {
      ...taskWithAlert(),
      recurrenceRules: [
        { "@type": "RecurrenceRule", frequency: "yearly", byDay: ["-1FR"], byMonth: [3] },
      ],
      recurrenceRulesLegacy: [
        { "@type": "RecurrenceRule", frequency: "yearly", byDay: ["-1FR"], byMonth: [3] },
      ],
    } as unknown as Task;

    const body = taskCreateFromTask(cached, "work");

    expect(body.recurrenceRules).toEqual([
      {
        "@type": "RecurrenceRule",
        frequency: "yearly",
        byDay: [{ "@type": "NDay", day: "fr", nthOfPeriod: -1 }],
        byMonth: ["3"],
      },
    ]);
    expect(body).not.toHaveProperty("recurrenceRulesLegacy");
  });
});
