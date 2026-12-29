import { useEffect } from "react";

export type TasksDetailChunk = typeof import("@/tasks-core/src/tasks-detail-chunk");

let loaded: TasksDetailChunk | null = null;
let loading: Promise<TasksDetailChunk> | null = null;

/**
 * The open task's pane holds the text editor, about half of Tasks, so it is its own chunk
 * (#3274): the list shows without waiting for it. Loads it (once); a failed load (offline
 * before it was cached) is tried again on the next call.
 */
export function loadTasksDetail(): Promise<TasksDetailChunk> {
  loading ??= import("@/tasks-core/src/tasks-detail-chunk").then(
    (module) => {
      loaded = module;
      return module;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** Fetches the pane in the background; a failed load is tried again when a task opens. */
export function preloadTasksDetail(): void {
  void loadTasksDetail().catch(() => {});
}

/** Once Tasks is on screen: fetch the pane while nothing else is going on, so opening a task does not wait. */
export function usePreloadTasksDetail(): void {
  useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(preloadTasksDetail, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(preloadTasksDetail, 1500);
    return () => window.clearTimeout(timer);
  }, []);
}

/** The chunk once it has loaded, to render without Suspense; null before. */
export function loadedTasksDetail(): TasksDetailChunk | null {
  return loaded;
}
