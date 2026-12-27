import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import type { Task, TasksAPIOperations } from "@/lib/models/tasks-types";
import { useTasksController } from "@/tasks-core/src/use-tasks-controller";

const queued: Array<{
  execute: (signal: AbortSignal, mark: (id: string) => void) => Promise<void>;
  revert?: (completed: Set<string> | undefined) => Promise<void>;
  undo: () => void;
}> = [];

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: vi.fn(),
    showError: vi.fn(),
    showSuccess: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-confirm-dialog", () => ({
  useConfirmDialog: () => ({ confirmDialog: null, requestConfirm: vi.fn() }),
}));
vi.mock("@/hooks/use-queued-mutation", () => ({
  useQueuedMutation: () => ({
    queueMutation: (mutation: (typeof queued)[number]) => queued.push(mutation),
    undoLatest: vi.fn(() => false),
  }),
}));

const task = (
  id: string,
  sortOrder: number,
  status: Task["workflowStatus"] = "needs-action",
): Task => ({
  "@type": "Task",
  id,
  taskListId: "inbox",
  uid: id,
  title: id,
  isDraft: false,
  sortOrder,
  workflowStatus: status,
  categories: [],
});

describe("moveBoardTask", () => {
  const base = createTasksAppBootstrap();
  const patchTask = vi.fn();
  const operations = {
    createTask: vi.fn(),
    patchTask,
    deleteTask: vi.fn(),
    moveTaskToList: vi.fn(),
  } satisfies TasksAPIOperations;

  beforeEach(() => {
    queued.length = 0;
    patchTask.mockReset();
    patchTask.mockImplementation(async (id: string, patch: object) => ({
      ...task(id, 0),
      ...patch,
    }));
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  const render = (tasks: Task[]) => {
    // One data object for every render, as the app holds it.
    const data = { ...base.data, tasks };
    return renderHook(() => useTasksController({ data, operations }));
  };

  it("writes one place for a drop between two cards and shows it at once", async () => {
    const { result } = render([task("a", 1024), task("b", 2048), task("c", 3072)]);
    act(() =>
      result.current.moveBoardTask("c", "needs-action", { targetTaskId: "b", edge: "top" }),
    );

    expect(result.current.boardTasks.find((item) => item.id === "c")?.sortOrder).toBe(1536);
    await act(async () => {
      await queued[0]!.execute(new AbortController().signal, vi.fn());
    });
    expect(patchTask).toHaveBeenCalledTimes(1);
    expect(patchTask.mock.calls[0]![0]).toBe("c");
    expect(patchTask.mock.calls[0]![1]).toEqual({ sortOrder: 1536 });
  });

  it("writes the status and the place in one patch when the card changes column", async () => {
    const { result } = render([task("a", 1024), task("x", 1024, "in-process")]);
    act(() =>
      result.current.moveBoardTask("a", "in-process", { targetTaskId: "x", edge: "bottom" }),
    );
    await act(async () => {
      await queued[0]!.execute(new AbortController().signal, vi.fn());
    });
    expect(patchTask.mock.calls[0]![1]).toEqual({ sortOrder: 2048, workflowStatus: "in-process" });
  });

  it("takes the card back to where it was on undo", async () => {
    const { result } = render([task("a", 1024), task("b", 2048)]);
    act(() =>
      result.current.moveBoardTask("b", "needs-action", { targetTaskId: "a", edge: "top" }),
    );
    expect(result.current.boardTasks.find((item) => item.id === "b")?.sortOrder).toBe(512);
    act(() => queued[0]!.undo());
    expect(result.current.boardTasks.find((item) => item.id === "b")?.sortOrder).toBe(2048);
  });

  it("writes nothing when the card is dropped where it already is", () => {
    const { result } = render([task("a", 1024), task("b", 2048)]);
    act(() => result.current.moveBoardTask("b", "needs-action", null));
    expect(queued).toHaveLength(0);
  });

  it("never writes a task of another list when it numbers the column", async () => {
    const other = { ...task("z", 0), taskListId: "other" };
    const { result } = render([task("a", 0), task("b", 0), task("c", 0), other]);
    act(() =>
      result.current.moveBoardTask("c", "needs-action", { targetTaskId: "b", edge: "top" }),
    );
    await act(async () => {
      await queued[0]!.execute(new AbortController().signal, vi.fn());
    });
    const patched = patchTask.mock.calls.map((call) => call[0]);
    expect(patched.length).toBeGreaterThan(0);
    expect(patched).not.toContain("z");
  });
});
