import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import {
  subtaskProgressByParentId,
  subtaskRelatedTo,
  subtasksOf,
  taskSubtaskParts,
  taskParentUid,
  withParentUid,
  withoutNestedSubtasks,
} from "@/lib/models/task-subtasks";

function task(uid: string, parentUid?: string, extra: Partial<Task> = {}): Task {
  return {
    "@type": "Task",
    id: `id-${uid}`,
    taskListId: "inbox",
    uid,
    title: uid,
    ...(parentUid ? { relatedTo: subtaskRelatedTo(parentUid) } : {}),
    ...extra,
  } as Task;
}

describe("task subtasks", () => {
  it("reads the parent link and ignores other relations", () => {
    expect(taskParentUid(task("c", "p"))).toBe("p");
    expect(
      taskParentUid(
        task("c", undefined, {
          relatedTo: {
            s: { "@type": "Relation", relation: { sibling: true } },
            p: { "@type": "Relation", relation: { parent: true } },
          },
        }),
      ),
    ).toBe("p");
    expect(
      taskParentUid(task("c", undefined, { relatedTo: { x: { relation: { child: true } } } })),
    ).toBeNull();
    expect(taskParentUid(task("self", "self"))).toBeNull();
  });

  it("reads the parent from a cached icsProps RELATED-TO", () => {
    const child = task("c", undefined, { icsProps: { "related-to": "p" } });
    expect(taskParentUid(child)).toBe("p");
    expect(
      taskParentUid(task("self", undefined, { icsProps: { "RELATED-TO": "self" } })),
    ).toBeNull();
    const tasks = [task("p"), child];
    expect(subtasksOf(tasks[0]!, tasks).map((t) => t.uid)).toEqual(["c"]);
    expect(withoutNestedSubtasks(tasks).map((t) => t.uid)).toEqual(["p"]);
  });

  it("uses the icsProps parent only while relatedTo is absent", () => {
    const icsProps = { "RELATED-TO": "p" };
    expect(taskParentUid(task("c", undefined, { relatedTo: null, icsProps }))).toBeNull();
    expect(taskParentUid(task("c", undefined, { relatedTo: {}, icsProps }))).toBeNull();
    const cached = task("c", undefined, { icsProps });
    expect(withParentUid(cached, null)).toBeNull();
    expect(withParentUid(cached, "Q")).toEqual({
      Q: { "@type": "Relation", relation: { parent: true } },
    });
  });

  it("finds the direct children", () => {
    const tasks = [task("p"), task("a", "p"), task("b", "p"), task("g", "a"), task("x")];
    expect(subtasksOf(tasks[0]!, tasks).map((t) => t.uid)).toEqual(["a", "b"]);
  });

  it("counts done and total per parent", () => {
    const tasks = [
      task("p"),
      task("a", "p", { workflowStatus: "completed" }),
      task("b", "p"),
      task("orphan", "gone"),
    ];
    expect(subtaskProgressByParentId(tasks).get("id-p")).toEqual({ done: 1, total: 2 });
    expect(subtaskProgressByParentId(tasks).has("id-gone")).toBe(false);
  });

  it("hides a child whose parent is a row, at any depth", () => {
    const rows = [task("p"), task("a", "p"), task("g", "a"), task("x")];
    expect(withoutNestedSubtasks(rows).map((t) => t.uid)).toEqual(["p", "x"]);
  });

  it("keeps a child whose parent is not in the rows", () => {
    const rows = [task("a", "p"), task("x")];
    expect(withoutNestedSubtasks(rows).map((t) => t.uid)).toEqual(["a", "x"]);
  });

  it("keeps the tasks of a parent loop as rows", () => {
    const rows = [task("a", "b"), task("b", "a")];
    expect(withoutNestedSubtasks(rows).map((t) => t.uid)).toEqual(["a", "b"]);
  });

  it("does not link a child to a parent in another list", () => {
    const tasks = [
      task("p", undefined, { taskListId: "a" }),
      task("c", "p", { taskListId: "b" }),
      task("d", "p", { taskListId: "a" }),
    ];
    expect(subtasksOf(tasks[0]!, tasks).map((t) => t.uid)).toEqual(["d"]);
    expect(subtaskProgressByParentId(tasks).get("id-p")).toEqual({ done: 0, total: 1 });
    expect(withoutNestedSubtasks(tasks).map((t) => t.uid)).toEqual(["p", "c"]);
    expect(
      taskSubtaskParts({ task: tasks[1]!, allTasks: tasks, writable: true }).parent,
    ).toBeNull();
  });
});
