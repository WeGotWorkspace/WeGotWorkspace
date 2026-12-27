import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import {
  taskRecurrenceRuleToRfc8984,
  taskWithRfc8984Recurrence,
} from "@/lib/models/task-recurrence";

function task(extra: Record<string, unknown>): Task {
  return {
    "@type": "Task",
    id: "task-1",
    taskListId: "inbox",
    uid: "urn:uuid:task-1",
    title: "Repeats",
    isDraft: false,
    sortOrder: 0,
    ...extra,
  } as Task;
}

describe("task recurrence in the RFC 8984 form (#3145)", () => {
  it("turns a legacy rule into NDay objects and string months", () => {
    expect(
      taskRecurrenceRuleToRfc8984({
        "@type": "RecurrenceRule",
        frequency: "yearly",
        byDay: ["MO", "-1FR", "2tu"],
        byMonth: [3, 12],
      }),
    ).toEqual({
      "@type": "RecurrenceRule",
      frequency: "yearly",
      byDay: [
        { "@type": "NDay", day: "mo" },
        { "@type": "NDay", day: "fr", nthOfPeriod: -1 },
        { "@type": "NDay", day: "tu", nthOfPeriod: 2 },
      ],
      byMonth: ["3", "12"],
    });
  });

  it("leaves an RFC 8984 rule as it is", () => {
    const rule = {
      "@type": "RecurrenceRule" as const,
      frequency: "monthly" as const,
      byDay: [{ "@type": "NDay" as const, day: "fr" as const, nthOfPeriod: -1 }],
      byMonth: ["3L"],
      byHour: [9],
    };
    expect(taskRecurrenceRuleToRfc8984(rule)).toEqual(rule);
  });

  it("drops the deprecated legacy copy and normalizes a cached legacy task", () => {
    const read = taskWithRfc8984Recurrence(
      task({
        recurrenceRules: [{ "@type": "RecurrenceRule", frequency: "weekly", byDay: ["MO"] }],
        recurrenceRulesLegacy: [{ "@type": "RecurrenceRule", frequency: "weekly", byDay: ["MO"] }],
      }),
    );
    expect(read.recurrenceRules).toEqual([
      { "@type": "RecurrenceRule", frequency: "weekly", byDay: [{ "@type": "NDay", day: "mo" }] },
    ]);
    expect(read).not.toHaveProperty("recurrenceRulesLegacy");
  });

  it("returns a task without rules unchanged", () => {
    const plain = task({ title: "Once" });
    expect(taskWithRfc8984Recurrence(plain)).toBe(plain);
  });
});
