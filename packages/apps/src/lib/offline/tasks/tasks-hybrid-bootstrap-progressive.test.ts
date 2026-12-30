import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTasksAppBootstrap, type TasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { tasksItemsTable, tasksListsTable } from "@/lib/offline/tasks/tasks-schema";
import { upsertTaskInCache } from "@/lib/offline/tasks/tasks-offline-store";

const username = "bea";
const full = createTasksAppBootstrap({
  session: {
    ...createTasksAppBootstrap().session,
    user: { ...createTasksAppBootstrap().session.user, username },
  },
});
const listId = full.data.taskLists[0]!.id;
const partial: TasksAppBootstrap = {
  ...full,
  data: { ...full.data, tasks: full.data.tasks.filter((task) => task.taskListId === listId) },
};
const edited = { ...full.data.tasks[0]!, title: "Renamed while the other lists loaded" };

const fetchSnapshot = vi.fn();
const syncTasksInbound = vi.fn();

vi.mock("@/lib/offline/core/browser-online", () => ({
  readBrowserOnline: () => true,
  isServerUnreachableError: () => false,
  subscribeBrowserOnline: () => () => undefined,
}));

// A cold browser: no account remembered, so no cache to reuse.
vi.mock("@/lib/offline/core/offline-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/offline-session")>()),
  readOfflineTasksUsername: () => null,
}));

vi.mock("@/lib/api/wgw/tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/tasks")>()),
  fetchTasksLiveBootstrapWithState: (options: unknown) => fetchSnapshot(options),
}));

vi.mock("@/lib/offline/tasks/tasks-inbound-sync", () => ({
  syncTasksInbound: (...args: unknown[]) => syncTasksInbound(...args),
}));

const { fetchTasksHybridBootstrap } = await import("@/lib/offline/tasks/tasks-hybrid-operations");

describe("fetchTasksHybridBootstrap on a cold load (#3271)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
    await db.outbox.clear();
    await tasksItemsTable(db).clear();
    await tasksListsTable(db).clear();
    await db.meta.clear();
    fetchSnapshot.mockImplementation(
      async (options?: { onProgress?: (partial: TasksAppBootstrap) => void }) => {
        options?.onProgress?.(partial);
        return { bootstrap: full, state: "s1" };
      },
    );
    // The pull from the snapshot's state finds the task changed while the rest loaded.
    syncTasksInbound.mockImplementation(async () => {
      await upsertTaskInCache(username, edited, false);
      return { changed: true, usedFullResync: false };
    });
  });

  it("paints the opened list first, then pulls what changed meanwhile before the full list", async () => {
    const painted: TasksAppBootstrap[] = [];
    const result = await fetchTasksHybridBootstrap({
      firstListId: listId,
      onProgress: (next) => painted.push(next),
    });

    expect(fetchSnapshot).toHaveBeenCalledWith(expect.objectContaining({ firstListId: listId }));
    expect(painted).toEqual([partial]);
    expect(syncTasksInbound).toHaveBeenCalledWith(username, { waitForLock: true });
    expect(result.data.tasks).toHaveLength(full.data.tasks.length);
    expect(result.data.tasks.find((task) => task.id === edited.id)?.title).toBe(edited.title);
  });

  it("does not pull again when nothing was painted before the snapshot was in", async () => {
    fetchSnapshot.mockResolvedValue({ bootstrap: full, state: "s1" });
    const result = await fetchTasksHybridBootstrap({ firstListId: listId, onProgress: vi.fn() });
    expect(syncTasksInbound).not.toHaveBeenCalled();
    expect(result).toBe(full);
  });
});
