import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import { boardColumns, placeTask } from "@/tasks-core/src/tasks-board-model";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";

function task(id: string, workflowStatus?: Task["workflowStatus"]): Task {
  return { id, title: id, workflowStatus } as Task;
}

describe("tasks board model", () => {
  it("groups by status, one column per shown status", () => {
    const all = boardColumns([task("a"), task("b", "in-process"), task("c", "cancelled")]);
    expect(all.map((c) => [c.status, c.tasks.length])).toEqual([
      ["needs-action", 1],
      ["in-process", 1],
      ["completed", 0],
      ["cancelled", 1],
    ]);
    const shown = new Set<TaskWorkflowStatus>(["completed", "needs-action"]);
    expect(boardColumns([task("a")], shown).map((c) => c.status)).toEqual([
      "needs-action",
      "completed",
    ]);
  });

  it("moves a task to another status, last in that column", () => {
    const tasks = [task("a"), task("b", "completed"), task("c")];
    const next = placeTask(tasks, "a", "completed", null);
    expect(next.map((t) => [t.id, t.workflowStatus ?? "needs-action"])).toEqual([
      ["b", "completed"],
      ["a", "completed"],
      ["c", "needs-action"],
    ]);
    // Already last in its column: the column order stays (b is in another column).
    const same = placeTask(tasks, "c", "needs-action", null);
    expect(boardColumns(same)[0]?.tasks.map((t) => t.id)).toEqual(["a", "c"]);
  });

  it("sorts within a column by dropping before or after a card", () => {
    const tasks = [task("a"), task("b"), task("c")];
    expect(
      placeTask(tasks, "c", "needs-action", { targetTaskId: "a", edge: "top" }).map((t) => t.id),
    ).toEqual(["c", "a", "b"]);
    expect(
      placeTask(tasks, "a", "needs-action", { targetTaskId: "b", edge: "bottom" }).map((t) => t.id),
    ).toEqual(["b", "a", "c"]);
    expect(placeTask(tasks, "a", "needs-action", { targetTaskId: "a", edge: "top" })).toBe(tasks);
  });
});
