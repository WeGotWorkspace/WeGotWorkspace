import { describe, expect, it } from "vitest";
import {
  DEFAULT_TASKS_VIEW,
  isTasksPathname,
  normalizeTasksView,
  tasksNavigateTarget,
  tasksTaskIdFromSearch,
  tasksViewFromLocation,
  validateTasksRouteSearch,
} from "@/tasks-core/src/tasks-route-search";
import { INBOX_TASK_LIST_ID } from "@/lib/models/task-lists";

describe("tasks-route-search", () => {
  it("recognizes only the tasks app prefix", () => {
    expect(isTasksPathname("/tasks")).toBe(true);
    expect(isTasksPathname("/tasks/state/today")).toBe(true);
    expect(isTasksPathname("/tasks/lists/inbox")).toBe(true);
    expect(isTasksPathname("/calendar")).toBe(false);
    expect(isTasksPathname("/contacts")).toBe(false);
    expect(isTasksPathname("/task")).toBe(false);
  });

  it("maps state and list paths to controller view keys", () => {
    expect(tasksViewFromLocation("/tasks/state/all", {})).toBe("state:all");
    expect(tasksViewFromLocation("/tasks/state/today", { stateSlug: "today" })).toBe("state:today");
    expect(
      tasksViewFromLocation("/tasks/lists/work", {
        listId: "work",
      }),
    ).toBe("list:work");
  });

  it("reads a tag view from a tag path (#2935)", () => {
    expect(tasksViewFromLocation("/tasks/tags/focus", {})).toBe("tag:focus");
    expect(tasksViewFromLocation("/tasks/tags/My%20Tag", {})).toBe("tag:My Tag");
    // A tag with a bare "%" (another CalDAV app) does not throw on the second decode.
    expect(tasksViewFromLocation("/tasks/tags/100%25", {})).toBe("tag:100%");
    expect(tasksViewFromLocation("/tasks/tags", { tagSlug: "client-a" })).toBe("tag:client-a");
    expect(tasksViewFromLocation("/tasks/tags", {})).toBe("state:all");
  });

  it("defaults bare /tasks and unknown paths to All Tasks", () => {
    expect(DEFAULT_TASKS_VIEW).toBe("state:all");
    expect(tasksViewFromLocation("/tasks", {})).toBe("state:all");
    expect(tasksViewFromLocation("/calendar", {})).toBe("state:all");
  });

  it("prefers pathname slugs when route params are not yet available", () => {
    expect(tasksViewFromLocation("/tasks/state/all", {})).toBe("state:all");
    expect(tasksViewFromLocation("/tasks/lists/inbox", {})).toBe("list:inbox");
  });

  it("maps priority paths to controller view keys", () => {
    expect(tasksViewFromLocation("/tasks/priority/high", { prioritySlug: "high" })).toBe(
      "priority:high",
    );
    expect(tasksViewFromLocation("/tasks/priority/medium", {})).toBe("priority:medium");
    expect(tasksViewFromLocation("/tasks/priority/low", {})).toBe("priority:low");
    expect(tasksViewFromLocation("/tasks/priority/none", {})).toBe("priority:none");
  });

  it("builds navigation targets from controller view state", () => {
    expect(tasksNavigateTarget("state:all")).toEqual({ to: "/tasks/state/all", params: {} });
    expect(tasksNavigateTarget("state:today")).toEqual({
      to: "/tasks/state/$stateSlug",
      params: { stateSlug: "today" },
    });
    expect(tasksNavigateTarget("tag:work")).toEqual({
      to: "/tasks/tags/$tagSlug",
      params: { tagSlug: "work" },
    });
    expect(tasksNavigateTarget("tag:My Tag")).toEqual({
      to: "/tasks/tags/$tagSlug",
      params: { tagSlug: "My%20Tag" },
    });
    expect(tasksNavigateTarget("unknown")).toEqual({ to: "/tasks/state/all", params: {} });
    expect(tasksNavigateTarget("list:personal")).toEqual({
      to: "/tasks/lists/$listId",
      params: { listId: "personal" },
    });
    expect(tasksNavigateTarget("priority:high")).toEqual({
      to: "/tasks/priority/$prioritySlug",
      params: { prioritySlug: "high" },
    });
    expect(tasksNavigateTarget("priority:none")).toEqual({
      to: "/tasks/priority/$prioritySlug",
      params: { prioritySlug: "none" },
    });
  });

  it("parses the task deep-link search param", () => {
    expect(tasksTaskIdFromSearch({ task: "milk" })).toBe("milk");
    expect(tasksTaskIdFromSearch({ task: "  " })).toBe("");
    expect(validateTasksRouteSearch({ task: "milk", extra: 1 })).toEqual({ task: "milk" });
    expect(validateTasksRouteSearch({})).toEqual({});
  });

  it("normalizes inbox aliases to the canonical list id from bootstrap", () => {
    const taskLists = [
      { id: "tl-inbox-uuid", role: "inbox", name: "Inbox" },
      { id: "work", name: "Work" },
    ];

    expect(normalizeTasksView(`list:${INBOX_TASK_LIST_ID}`, taskLists)).toBe("list:tl-inbox-uuid");
    expect(normalizeTasksView("list:tl-inbox-uuid", taskLists)).toBe("list:tl-inbox-uuid");
    expect(normalizeTasksView("list:work", taskLists)).toBe("list:work");
    expect(normalizeTasksView("state:today", taskLists)).toBe("state:today");
    expect(normalizeTasksView("tag:work", taskLists)).toBe("tag:work");
  });
});
