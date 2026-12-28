/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppToastShowOptions } from "@/hooks/use-app-toast";
import { createSharedTasksLists, createTasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import type { Task, TaskPatch, TasksAPIOperations, TasksUIData } from "@/lib/models/tasks-types";
import { useTasksController } from "@/tasks-core/src/use-tasks-controller";

const toast = vi.hoisted(() => ({
  show: vi.fn((_title: string, _options?: unknown) => "toast-1" as string | number),
  showError: vi.fn(),
}));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: toast.show,
    showError: toast.showError,
    showSuccess: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const bootstrap = createTasksAppBootstrap();
// One task in a list you can only read, to prove it is left alone.
const data: TasksUIData = {
  ...bootstrap.data,
  taskLists: createSharedTasksLists(),
  tasks: [
    ...bootstrap.data.tasks,
    {
      ...bootstrap.data.tasks.find((task) => task.id === "task-buy-milk")!,
      id: "task-read-only",
      uid: "task-read-only",
      taskListId: "shared-inbox",
      categories: ["work", "shared-only"],
    },
  ],
};

function createOperations() {
  const server = new Map(data.tasks.map((task) => [task.id, task] as const));
  let version = 0;
  return {
    createTask: vi.fn(),
    patchTask: vi.fn(async (taskId: string, patch: TaskPatch) => {
      const next = { ...server.get(taskId)!, ...patch, etag: `"v${++version}"` } as Task;
      server.set(taskId, next);
      return next;
    }),
    deleteTask: vi.fn(async () => undefined),
    moveTaskToList: vi.fn(),
  } satisfies TasksAPIOperations;
}

function renderTasks(operations: TasksAPIOperations) {
  return renderHook(() => useTasksController({ data, operations }));
}

function categoriesOf(result: { current: { visibleTasks: Task[] } }, taskId: string) {
  return result.current.visibleTasks.find((task) => task.id === taskId)?.categories;
}

function lastToast() {
  return toast.show.mock.calls.at(-1)?.[0];
}

function pressUndo() {
  const options = toast.show.mock.calls
    .map((call) => call[1] as AppToastShowOptions | undefined)
    .filter((item) => item?.canUndo)
    .at(-1);
  if (!options?.onUndo) throw new Error("no undo toast shown");
  act(() => options.onUndo!());
}

/** The `categories` each patch sent, in order. */
function sentCategories(operations: ReturnType<typeof createOperations>) {
  return operations.patchTask.mock.calls.map(([taskId, patch]) => [taskId, patch.categories]);
}

beforeEach(() => {
  toast.show.mockClear();
  toast.showError.mockClear();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

describe("useTasksTags", () => {
  it("lists the tags in use A–Z", () => {
    const { result } = renderTasks(createOperations());
    expect(result.current.tags.tagsInUse).toEqual(["errands", "review", "shared-only", "work"]);
  });

  it("adds a tag at once, on the task's save chain, and Undo takes only that tag off", async () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);

    act(() => result.current.tags.addTaskTag("task-buy-milk", "Client-A"));
    expect(categoriesOf(result, "task-buy-milk")).toEqual(["errands", "client-a"]);
    expect(lastToast()).toBe("Added client-a");
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(1));
    expect(operations.patchTask).toHaveBeenCalledWith(
      "task-buy-milk",
      { categories: ["errands", "client-a"] },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    pressUndo();
    expect(categoriesOf(result, "task-buy-milk")).toEqual(["errands"]);
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(2));
    // Against the version the add produced, so the server does not refuse it as a conflict.
    expect(operations.patchTask).toHaveBeenLastCalledWith(
      "task-buy-milk",
      { categories: ["errands"] },
      expect.objectContaining({ ifMatch: '"v1"' }),
    );
  });

  it("refuses a tag outside a–z and hyphen and sends nothing", async () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);
    act(() => result.current.tags.addTaskTag("task-buy-milk", "Client A"));
    await act(async () => undefined);
    expect(operations.patchTask).not.toHaveBeenCalled();
  });

  it("removes a tag another app wrote in its own case, and Undo puts it back as it was", async () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);
    act(() => result.current.tags.addTaskTag("task-overdue", "home"));
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(1));

    act(() => result.current.tags.removeTaskTag("task-review-spec", "Review"));
    expect(categoriesOf(result, "task-review-spec")).toEqual(["work"]);
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(2));
    pressUndo();
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(3));
    expect(sentCategories(operations).at(-1)).toEqual(["task-review-spec", ["work", "review"]]);
  });

  it("tags dropped tasks you can edit, skips the rest, and undoes in one go", async () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);

    act(() =>
      result.current.tags.tagTasks(
        ["task-buy-milk", "task-overdue", "task-review-spec", "task-read-only"],
        "urgent",
      ),
    );
    expect(lastToast()).toBe("Tagged 3 tasks with urgent");
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(3));
    expect(operations.patchTask.mock.calls.map(([taskId]) => taskId)).not.toContain(
      "task-read-only",
    );

    pressUndo();
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(6));
    expect(sentCategories(operations).slice(3)).toEqual([
      ["task-buy-milk", ["errands"]],
      ["task-review-spec", ["work", "review"]],
      ["task-overdue", []],
    ]);
  });

  it("renames a tag on the tasks you can edit, follows it in the view, and Undo goes back", async () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);
    act(() => result.current.selectView("tag:work"));

    act(() => result.current.tags.renameTag("work", "client-a"));
    expect(result.current.view).toBe("tag:client-a");
    expect(lastToast()).toBe(
      "Renamed to “client-a” on 3 tasks. 1 read-only task kept the old tag.",
    );
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(3));
    expect(sentCategories(operations)).toEqual([
      ["task-review-spec", ["review", "client-a"]],
      ["task-two-reminders", ["client-a"]],
      ["task-done", ["client-a"]],
    ]);

    pressUndo();
    expect(result.current.view).toBe("tag:work");
    await vi.waitFor(() => expect(operations.patchTask).toHaveBeenCalledTimes(6));
    expect(sentCategories(operations).at(3)).toEqual(["task-review-spec", ["review", "work"]]);
  });

  it("says why a rename to an invalid name does nothing", () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);
    act(() => result.current.tags.renameTag("work", "Client A"));
    expect(toast.showError).toHaveBeenCalledWith("A tag may only use letters a–z and -");
    expect(operations.patchTask).not.toHaveBeenCalled();
  });

  it("says so when every task with the tag is read-only", () => {
    const operations = createOperations();
    const { result } = renderTasks(operations);
    act(() => result.current.tags.renameTag("shared-only", "mine"));
    expect(toast.showError).toHaveBeenCalledWith(
      "Every task with this tag is read-only, so nothing was renamed.",
    );
    expect(operations.patchTask).not.toHaveBeenCalled();
  });
});
