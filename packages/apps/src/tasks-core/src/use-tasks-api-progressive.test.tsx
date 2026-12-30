import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createTasksAppBootstrap, type TasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import type { TasksBootstrapLoadOptions } from "@/lib/offline/tasks/tasks-hybrid-operations";
import { useTasksAPI } from "./use-tasks-api";
import type { TasksApiSource } from "./tasks-api-source";

// A cold browser: no cache, so the real `useHybridBootstrap` runs the load with progress.
vi.mock("@/lib/offline/core/offline-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/offline-session")>()),
  readOfflineTasksUsername: () => null,
}));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ show: vi.fn(), showError: vi.fn() }),
}));

const full = createTasksAppBootstrap();
const listId = full.data.taskLists[0]!.id;
const partial: TasksAppBootstrap = {
  ...full,
  data: { ...full.data, tasks: full.data.tasks.filter((task) => task.taskListId === listId) },
};

function slowSource() {
  const seen: (TasksBootstrapLoadOptions | undefined)[] = [];
  let finish: () => void = () => {};
  const source: TasksApiSource = {
    loadBootstrap: (options) => {
      seen.push(options);
      options?.onProgress?.(partial);
      return new Promise((resolve) => (finish = () => resolve(full)));
    },
    createOperations: () => undefined,
  };
  return { source, seen, finish: () => finish() };
}

describe("useTasksAPI on a cold load (#3271)", () => {
  it("shows the opened list before the other lists, then all of them", async () => {
    const { source, seen, finish } = slowSource();
    const { result } = renderHook(() => useTasksAPI(source, { firstListId: listId }));

    await waitFor(() => expect(result.current.phase).toBe("ready"));
    expect(seen[0]?.firstListId).toBe(listId);
    expect(result.current.data.tasks).toHaveLength(partial.data.tasks.length);
    // The rest is still loading: the refresh control spins.
    expect(result.current.listRefreshing).toBe(true);

    await act(async () => finish());
    expect(result.current.data.tasks).toHaveLength(full.data.tasks.length);
    expect(result.current.listRefreshing).toBe(false);
    // One load: painting the first list did not start another.
    expect(seen).toHaveLength(1);
    expect(result.current.successVersion).toBe(1);
  });

  it("keeps the first list it was given when the view changes", async () => {
    const { source, seen, finish } = slowSource();
    const { result, rerender } = renderHook(
      ({ firstListId }: { firstListId?: string }) => useTasksAPI(source, { firstListId }),
      { initialProps: { firstListId: listId } },
    );
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    rerender({ firstListId: "another" });
    await act(async () => finish());
    expect(seen).toHaveLength(1);
  });
  it("tells the views apart from empty ones while the other lists load", async () => {
    const { source, finish } = slowSource();
    const { result } = renderHook(() => useTasksAPI(source, { firstListId: listId }));
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    expect(result.current.loadingRest).toBe(true);
    await act(async () => finish());
    expect(result.current.loadingRest).toBe(false);
  });

  it("reads again when a task was edited during the load", async () => {
    const edited: TasksAppBootstrap = {
      ...full,
      data: { ...full.data, tasks: full.data.tasks.slice(1) },
    };
    let calls = 0;
    let finish: () => void = () => {};
    let operations: ReturnType<TasksApiSource["createOperations"]>;
    const source: TasksApiSource = {
      loadBootstrap: (options) => {
        calls += 1;
        if (calls > 1) return Promise.resolve(edited);
        options?.onProgress?.(partial);
        return new Promise((resolve) => (finish = () => resolve(full)));
      },
      createOperations: () => {
        operations = { deleteTask: vi.fn(() => Promise.resolve()) } as never;
        return operations;
      },
    };
    const { result } = renderHook(() => useTasksAPI(source, { firstListId: listId }));
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await act(async () => {
      await result.current.operations?.deleteTask?.("x");
    });
    await act(async () => finish());
    await waitFor(() => expect(result.current.data.tasks).toHaveLength(edited.data.tasks.length));
    expect(calls).toBe(2);
  });
  it("reads again when a task is edited during the re-read", async () => {
    const afterFirst: TasksAppBootstrap = {
      ...full,
      data: { ...full.data, tasks: full.data.tasks.slice(1) },
    };
    const last: TasksAppBootstrap = {
      ...full,
      data: { ...full.data, tasks: full.data.tasks.slice(2) },
    };
    const releases: (() => void)[] = [];
    let calls = 0;
    const source: TasksApiSource = {
      loadBootstrap: (options) => {
        calls += 1;
        if (calls === 1) {
          options?.onProgress?.(partial);
          return new Promise((resolve) => releases.push(() => resolve(full)));
        }
        if (calls === 2) return new Promise((resolve) => releases.push(() => resolve(afterFirst)));
        return Promise.resolve(last);
      },
      createOperations: () => ({ deleteTask: vi.fn(() => Promise.resolve()) }) as never,
    };
    const { result } = renderHook(() => useTasksAPI(source, { firstListId: listId }));
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await act(async () => {
      await result.current.operations?.deleteTask?.("x");
    });
    await act(async () => releases[0]!());
    await waitFor(() => expect(calls).toBe(2));
    // A second edit while the re-read is held: its snapshot is older than the edit.
    await act(async () => {
      await result.current.operations?.deleteTask?.("y");
    });
    await act(async () => releases[1]!());
    await waitFor(() => expect(result.current.data.tasks).toHaveLength(last.data.tasks.length));
    expect(calls).toBe(3);
  });
});
