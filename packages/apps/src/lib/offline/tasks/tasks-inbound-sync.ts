import {
  fetchTasksLiveBootstrapWithState,
  isTasksCannotCalculateChanges,
  pullTasksChanges,
} from "@/lib/api/wgw/tasks";
import { withOutboxLock, withOutboxLockIfFree } from "@/lib/offline/core/connectivity-sync-runner";
import { isCrossTabLockTimeout } from "@/lib/offline/core/cross-tab-lock";
import { inSyncScope, syncPassAllowed, syncScope } from "@/lib/offline/core/lean-sync";
import { readOpenedItemIds } from "@/lib/offline/core/opened-items";
import { TASKS_DOMAIN } from "@/lib/offline/tasks/tasks-schema";
import {
  ingestRemoteTaskChanges,
  ingestRemoteTaskList,
  ingestRemoteTaskListDestroyed,
  readTasksPendingWrites,
  reconcileTasksSnapshot,
  type TaskFilter,
} from "@/lib/offline/tasks/tasks-inbound";
import {
  listCachedTasksForList,
  readTasksChangesState,
  writeTasksChangesState,
} from "@/lib/offline/tasks/tasks-offline-store";

/** Same cadence as the Contacts inbound poll. */
export const TASKS_INBOUND_POLL_MS = 10_000;

/** How long a reconnect pull waits for a flush that another tab is running. */
const RECONNECT_LOCK_WAIT_MS = 30_000;

export type TasksInboundSyncResult = {
  changed: boolean;
  usedFullResync: boolean;
};

/**
 * What this device keeps of the server's tasks: `full` all of them; `lean` the recently
 * changed ones, the ones opened, and the ones with a queued write.
 */
async function taskFilter(username: string): Promise<TaskFilter> {
  const scope = syncScope("tasks");
  if (scope.mode !== "lean") return () => true;
  const kept = new Set([
    ...(await readOpenedItemIds(username, "tasks")),
    ...(await readTasksPendingWrites(username)).tasks.keys(),
  ]);
  return (task) => {
    const updated = task.updated ? Date.parse(task.updated) : Number.NaN;
    return inSyncScope(
      scope,
      { id: task.id ?? "", timeMs: Number.isNaN(updated) ? null : updated },
      kept,
    );
  };
}

/**
 * Full snapshot after `cannotCalculateChanges` (or with no stored state):
 * the existing bootstrap load, reconciled so queued local writes survive.
 * The state comes from the snapshot's own request, read before the tasks.
 */
async function fullResync(username: string): Promise<TasksInboundSyncResult> {
  const { bootstrap, state } = await fetchTasksLiveBootstrapWithState();
  await reconcileTasksSnapshot(
    username,
    bootstrap.data.taskLists,
    bootstrap.data.tasks,
    await taskFilter(username),
  );
  await writeTasksChangesState(username, state);
  return { changed: true, usedFullResync: true };
}

async function pull(username: string): Promise<TasksInboundSyncResult> {
  // `off` stores nothing: no request, and no token that would claim a pull happened.
  if (!syncPassAllowed(syncScope("tasks"))) return { changed: false, usedFullResync: false };
  const since = await readTasksChangesState(username);
  if (since === null) return fullResync(username);

  // One request: what changed in lists and tasks, and the changed records.
  // A failed request leaves the cache as it is.
  let delta;
  try {
    delta = await pullTasksChanges(since);
  } catch (error) {
    if (!isTasksCannotCalculateChanges(error)) throw error;
    return fullResync(username);
  }

  const { lists, tasks } = delta;
  if (
    lists.records.length +
      lists.destroyed.length +
      tasks.records.length +
      tasks.destroyed.length ===
    0
  ) {
    if (delta.newState !== since) await writeTasksChangesState(username, delta.newState);
    return { changed: false, usedFullResync: false };
  }

  const pending = await readTasksPendingWrites(username);
  for (const list of lists.records) {
    await ingestRemoteTaskList(username, list, pending);
  }
  // The tasks of a list that is gone are reported destroyed too; the list's own
  // removal below handles them (and their clashes) once.
  const inGoneLists = new Set<string>();
  for (const taskListId of lists.destroyed) {
    for (const task of await listCachedTasksForList(username, taskListId)) inGoneLists.add(task.id);
  }
  // A task this device already holds stays fresh, also outside the `lean` window.
  await ingestRemoteTaskChanges(
    username,
    tasks.records,
    tasks.destroyed.filter((id) => !inGoneLists.has(id)),
    pending,
    await taskFilter(username),
  );
  for (const taskListId of lists.destroyed) {
    await ingestRemoteTaskListDestroyed(username, taskListId, pending);
  }
  await writeTasksChangesState(username, delta.newState);
  return { changed: true, usedFullResync: false };
}

/**
 * Pull server changes into the Tasks cache: `TaskList/changes` and
 * `Task/changes` since the stored state with the changed records, in one JMAP
 * request; upsert what changed and drop what was destroyed. Runs under the outbox lock so it never races a
 * flush. Returns undefined when the lock was busy (`waitForLock` false) or did
 * not come free in time; throws when a request fails (the cache is untouched).
 */
export async function syncTasksInbound(
  username: string,
  opts?: { waitForLock?: boolean },
): Promise<TasksInboundSyncResult | undefined> {
  if (!username) return undefined;
  if (!opts?.waitForLock) {
    return withOutboxLockIfFree(TASKS_DOMAIN, username, () => pull(username));
  }
  try {
    return await withOutboxLock(TASKS_DOMAIN, username, () => pull(username), {
      maxWaitMs: RECONNECT_LOCK_WAIT_MS,
    });
  } catch (error) {
    if (isCrossTabLockTimeout(error)) return undefined;
    throw error;
  }
}
