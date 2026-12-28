import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import { collectTaskTags, filterTasksByView } from "@/tasks-core/src/tasks-task-utils";
import {
  nextTasksTagView,
  planTaskTagRename,
  tagOfView,
  taskTagChange,
  withTagDelta,
} from "@/tasks-core/src/tasks-tags";
import { tagInUseOfView } from "@/tasks-core/src/tasks-tags-ui";

function task(id: string, categories: string[], taskListId = "work"): Task {
  return { "@type": "Task", id, taskListId, uid: id, title: id, categories } as Task;
}

describe("tag views", () => {
  it("reads the tag of a view", () => {
    expect(tagOfView("tag:client-a")).toBe("client-a");
    expect(tagOfView("state:all")).toBeNull();
  });

  it("goes back to All when the view's tag is picked again, ignoring case", () => {
    expect(nextTasksTagView("state:all", "work")).toBe("tag:work");
    expect(nextTasksTagView("tag:work", "work")).toBe("state:all");
    expect(nextTasksTagView("tag:Work", "work")).toBe("state:all");
    expect(nextTasksTagView("tag:home", "work")).toBe("tag:work");
  });

  it("finds the tag in use for a view in its own spelling", () => {
    expect(tagInUseOfView("tag:work stuff", ["Work Stuff", "home"])).toBe("Work Stuff");
    expect(tagInUseOfView("tag:gone", ["home"])).toBeNull();
    expect(tagInUseOfView("state:all", ["home"])).toBeNull();
  });

  it("filters across lists on a tag, ignoring case", () => {
    const tasks = [task("a", ["Work"], "inbox"), task("b", ["work"]), task("c", ["home"])];
    expect(filterTasksByView(tasks, "tag:work").map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("lists each tag in use once, ignoring case, A–Z", () => {
    const tasks = [task("a", ["work", " home "]), task("b", ["Work", "client-a"])];
    expect(collectTaskTags(tasks)).toEqual(["client-a", "home", "work"]);
  });
});

describe("withTagDelta", () => {
  it("removes in any case and adds once, keeping the spelling given", () => {
    expect(withTagDelta(["Work Stuff", "home"], { tagsRemove: ["work stuff"] })).toEqual(["home"]);
    expect(withTagDelta(["home"], { tagsAdd: ["Work Stuff"] })).toEqual(["home", "Work Stuff"]);
    expect(withTagDelta(["Home"], { tagsAdd: ["home"] })).toEqual(["Home"]);
  });
});

describe("taskTagChange", () => {
  it("returns the delta and the exact way back", () => {
    expect(taskTagChange(task("a", ["Work Stuff"]), { tagsRemove: ["work stuff"] })).toEqual({
      taskId: "a",
      delta: { tagsRemove: ["work stuff"] },
      inverse: { tagsAdd: ["Work Stuff"] },
    });
  });

  it("is null when the task already is that way", () => {
    expect(taskTagChange(task("a", ["work"]), { tagsAdd: ["work"] })).toBeNull();
    expect(taskTagChange(task("a", []), { tagsRemove: ["work"] })).toBeNull();
  });
});

describe("planTaskTagRename", () => {
  const writable = (item: Task) => item.taskListId !== "read-only";

  it("renames on the tasks you can edit and counts the ones you cannot", () => {
    const plan = planTaskTagRename(
      [
        task("a", ["work"]),
        task("b", ["Work", "home"]),
        task("c", ["work"], "read-only"),
        task("d", ["home"]),
      ],
      "work",
      "client-a",
      writable,
    );
    expect(plan?.changes.map((change) => change.taskId)).toEqual(["a", "b"]);
    expect(plan?.skippedCount).toBe(1);
    expect(plan?.changes[1]?.inverse).toEqual({ tagsAdd: ["Work"], tagsRemove: ["client-a"] });
  });

  it("merges into a tag the task already has: Undo only puts the old one back", () => {
    const plan = planTaskTagRename([task("a", ["work", "client-a"])], "work", "client-a", writable);
    expect(plan?.changes[0]?.inverse).toEqual({ tagsAdd: ["work"] });
  });

  it("refuses a name outside the tag rule and plans nothing for an unchanged name", () => {
    expect(planTaskTagRename([task("a", ["work"])], "work", "Client A", writable)).toBeNull();
    expect(planTaskTagRename([task("a", ["work"])], "work", "work", writable)?.changes).toEqual([]);
  });
});
