import type {
  Task,
  TaskCreate,
  TaskList,
  TaskListCreate,
  TaskListPatch,
  TaskPatch,
  TasksAPIOperations,
  TasksMutationOpts,
} from "@/lib/models/tasks-types";
import { mergeShareWith } from "@/lib/sharing/collection-share";
import {
  createTask,
  createTaskList,
  deleteTask,
  deleteTaskList,
  fetchTasksAccountPart,
  fetchTasksLiveBootstrap,
  fetchTasksLiveBootstrapWithState,
  getTask,
  importTasksLive,
  listTaskListMembers,
  moveTask,
  patchTask,
  patchTaskList,
  readTasksState,
} from "@/lib/api/wgw/tasks";
import { searchCollectionSharePrincipals } from "@/lib/api/wgw/calendar";
import { isServerUnreachableError, readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  applyTaskPatch,
  taskEtag,
  withExplicitAlertsClear,
} from "@/lib/offline/tasks/tasks-patch-merge";
import {
  createTempTaskId,
  createTempTaskListId,
  enqueueCoalescedTaskUpdate,
  enqueueOutboxMutation,
  readTasksBootstrapFromCache,
  readTasksChangesState,
  removeTaskFromCache,
  removeTaskListFromCache,
  tasksOutboxTaskId,
  upsertTaskInCache,
  readCachedTaskListMembers,
  writeCachedTaskListMembers,
  upsertTaskListInCache,
  writeTasksBootstrapToCache,
  writeTasksChangesState,
} from "@/lib/offline/tasks/tasks-offline-store";
import { listOutboxMutationsForDomain } from "@/lib/offline/core/outbox-store";
import { TASKS_DOMAIN, tasksItemsTable } from "@/lib/offline/tasks/tasks-schema";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { flushTasksOutbox, type OutboxFlushResult } from "@/lib/offline/tasks/tasks-outbox-flush";
import { reportTasksSyncConflicts } from "@/lib/offline/tasks/tasks-sync-conflicts";
import { readOfflineTasksUsername } from "@/lib/offline/core/offline-session";
import {
  ConnectivitySyncRunner,
  ConnectivitySyncRunnerRegistry,
  withOutboxLock,
} from "@/lib/offline/core/connectivity-sync-runner";
import { isCrossTabLockTimeout } from "@/lib/offline/core/cross-tab-lock";
import { OfflineNotCachedError } from "@/lib/offline/core/offline-not-cached-error";
import { syncTasksInbound } from "@/lib/offline/tasks/tasks-inbound-sync";

function concurrencyEtag(task: Task, opts?: TasksMutationOpts): string | undefined {
  return opts?.ifMatch ?? taskEtag(task);
}

function rethrowUnlessOfflineQueue(error: unknown, opts?: TasksMutationOpts): void {
  if (opts?.signal?.aborted) throw error;
  if (error instanceof DOMException && error.name === "AbortError") throw error;
  if (!isServerUnreachableError(error)) throw error;
}

const syncRunnerRegistry = new ConnectivitySyncRunnerRegistry<OutboxFlushResult>(TASKS_DOMAIN);

async function flushTasksOutboxAndReport(username: string): Promise<OutboxFlushResult> {
  const result = await flushTasksOutbox(username);
  reportTasksSyncConflicts(result.etagMismatches);
  return result;
}

function runnerFor(username: string): ConnectivitySyncRunner<OutboxFlushResult> {
  return syncRunnerRegistry.getOrCreate(username, async () => flushTasksOutboxAndReport(username));
}

async function resolveCachedTask(
  username: string,
  taskId: string,
  opts?: TasksMutationOpts,
): Promise<Task | undefined> {
  const cached = await readTasksBootstrapFromCache(username);
  const fromCache = cached?.data.tasks.find((task) => task.id === taskId);
  if (fromCache || !readBrowserOnline()) return fromCache;

  try {
    return await getTask(taskId, opts);
  } catch (error) {
    if (isServerUnreachableError(error)) return fromCache;
    throw error;
  }
}

/**
 * The UID a create keeps on every send (#2155). Safari reports a create that a
 * reload cut off as failed although the server stored it; the outbox resend
 * then carries the same UID, and the server answers with the stored task.
 */
function withClientUid(body: TaskCreate): TaskCreate {
  return body.uid ? body : { ...body, uid: `urn:uuid:${crypto.randomUUID()}` };
}

async function queueOfflineCreate(username: string, body: TaskCreate): Promise<Task> {
  const tempId = createTempTaskId();
  const listId = Object.keys(body.taskListIds).find((id) => body.taskListIds[id]) ?? "default";
  const optimistic: Task = {
    "@type": "Task",
    id: tempId,
    taskListId: listId,
    uid: body.uid ?? `urn:uuid:${crypto.randomUUID()}`,
    title: body.title,
    description: body.description ?? null,
    due: body.due ?? null,
    ...(body.start !== undefined ? { start: body.start } : {}),
    ...(body.showWithoutTime !== undefined ? { showWithoutTime: body.showWithoutTime } : {}),
    ...(body.timeZone !== undefined ? { timeZone: body.timeZone } : {}),
    workflowStatus: body.workflowStatus ?? "needs-action",
    priority: body.priority ?? null,
    isDraft: false,
    sortOrder: Number.MAX_SAFE_INTEGER,
    categories: body.categories ?? [],
    alerts: body.alerts,
    ...(body.relatedTo ? { relatedTo: body.relatedTo } : {}),
    etag: `local-etag-${tempId}`,
  };
  await upsertTaskInCache(username, optimistic, true);
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: TASKS_DOMAIN,
    op: "create",
    payload: JSON.stringify({
      creationId: tempId,
      tempTaskId: tempId,
      body,
    }),
  });
  return optimistic;
}

/**
 * Whether a write to `taskId` is still in the outbox. A later write must queue behind
 * it: sent at once, it would land first and the older queued patch would undo it.
 */
async function hasQueuedTaskWrite(username: string, taskId: string): Promise<boolean> {
  const rows = await listOutboxMutationsForDomain(username, TASKS_DOMAIN);
  return rows.some((row) => tasksOutboxTaskId(row) === taskId);
}

async function queueOfflinePatch(
  username: string,
  taskId: string,
  patch: TaskPatch,
  existing: Task,
  opts?: TasksMutationOpts,
): Promise<Task> {
  const etag = concurrencyEtag(existing, opts);
  const optimistic = applyTaskPatch(existing, patch);
  await upsertTaskInCache(username, optimistic, true);
  await enqueueCoalescedTaskUpdate(
    username,
    taskId,
    withExplicitAlertsClear(patch, existing),
    etag,
  );
  return optimistic;
}

async function queueOfflineMove(
  username: string,
  taskId: string,
  taskListId: string,
  existing: Task,
  opts?: TasksMutationOpts,
): Promise<Task> {
  const etag = concurrencyEtag(existing, opts);
  const optimistic = { ...existing, taskListId };
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  await db.transaction("rw", [tasksItemsTable(db), db.outbox], async () => {
    await upsertTaskInCache(username, optimistic, true);
    // A queued move of this task becomes this one, so Undo offline leaves one row. A row
    // already on its way is sent again by the flush (see `settleSentOutboxMutation`).
    const rows = await db.outbox.where("domain").equals(TASKS_DOMAIN).toArray();
    const queued = rows.find((row) => row.op === "move" && tasksOutboxTaskId(row) === taskId);
    if (queued) {
      await db.outbox.put({ ...queued, payload: JSON.stringify({ taskId, taskListId }) });
      return;
    }
    await enqueueOutboxMutation(username, {
      id: crypto.randomUUID(),
      domain: TASKS_DOMAIN,
      op: "move",
      payload: JSON.stringify({ taskId, taskListId }),
      ifInState: etag,
    });
  });
  return optimistic;
}

async function queueOfflineDelete(
  username: string,
  taskId: string,
  etag: string | undefined,
): Promise<void> {
  await removeTaskFromCache(username, taskId);
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: TASKS_DOMAIN,
    op: "delete",
    payload: JSON.stringify({ taskId }),
    ifInState: etag,
  });
}

async function queueOfflineListCreate(username: string, body: TaskListCreate): Promise<TaskList> {
  const tempId = createTempTaskListId();
  const optimistic: TaskList = {
    id: tempId,
    name: body.name,
    color: body.color ?? null,
    scope: body.groupSlug ? "group" : "personal",
    groupSlug: body.groupSlug ?? null,
    sortOrder: Number.MAX_SAFE_INTEGER,
    isDefault: false,
    isSubscribed: true,
    myRights: {
      mayReadItems: true,
      mayWriteAll: true,
      mayWriteOwn: true,
      mayUpdatePrivate: true,
      mayRSVP: true,
      mayAdmin: true,
      mayDelete: true,
      mayShare: true,
    },
  };
  await upsertTaskListInCache(username, optimistic);
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: TASKS_DOMAIN,
    op: "listCreate",
    payload: JSON.stringify({
      creationId: tempId,
      tempListId: tempId,
      body,
    }),
  });
  return optimistic;
}

async function queueOfflineListPatch(
  username: string,
  taskListId: string,
  patch: TaskListPatch,
  existing: TaskList,
): Promise<TaskList> {
  const { shareWith, ...rest } = patch;
  const optimistic: TaskList = {
    ...existing,
    ...rest,
    ...(shareWith !== undefined
      ? { shareWith: mergeShareWith(existing.shareWith, shareWith ?? {}) as TaskList["shareWith"] }
      : {}),
  };
  await upsertTaskListInCache(username, optimistic);
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: TASKS_DOMAIN,
    op: "listUpdate",
    payload: JSON.stringify({ taskListId, patch }),
  });
  return optimistic;
}

async function queueOfflineListDelete(
  username: string,
  taskListId: string,
  onDestroyRemoveContents?: boolean,
): Promise<void> {
  await removeTaskListFromCache(username, taskListId);
  if (onDestroyRemoveContents) {
    const cached = await readTasksBootstrapFromCache(username);
    if (cached) {
      for (const task of cached.data.tasks.filter((entry) => entry.taskListId === taskListId)) {
        await removeTaskFromCache(username, task.id);
      }
    }
  }
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: TASKS_DOMAIN,
    op: "listDelete",
    payload: JSON.stringify({ taskListId, onDestroyRemoveContents: !!onDestroyRemoveContents }),
  });
}

export const TASKS_IMPORT_OFFLINE_MESSAGE = "ICS import requires an internet connection";

export function createHybridTasksOperations(username: string): TasksAPIOperations {
  const runner = runnerFor(username);

  return {
    createTask: async (input, opts) => {
      const body = withClientUid(input);
      if (!readBrowserOnline()) {
        return queueOfflineCreate(username, body);
      }
      try {
        const task = await createTask(body, opts);
        await upsertTaskInCache(username, task, false);
        await runner.flush();
        return task;
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts);
        return queueOfflineCreate(username, body);
      }
    },
    patchTask: async (taskId, patch, opts) => {
      const existing = await resolveCachedTask(username, taskId, opts);
      if (!existing) {
        throw new Error(
          !readBrowserOnline() ? "Task not found in cache while offline" : "Task not found",
        );
      }
      if (!readBrowserOnline()) {
        return queueOfflinePatch(username, taskId, patch, existing, opts);
      }
      if (await hasQueuedTaskWrite(username, taskId)) {
        const queued = await queueOfflinePatch(username, taskId, patch, existing, opts);
        void runner.flushAfterWrite();
        return queued;
      }
      const etag = concurrencyEtag(existing, opts);
      try {
        const task = await patchTask(taskId, patch, { ...opts, ifMatch: etag });
        await upsertTaskInCache(username, task, false);
        await runner.flush();
        return task;
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts);
        return queueOfflinePatch(username, taskId, patch, existing, opts);
      }
    },
    deleteTask: async (taskId, opts) => {
      const cached = await readTasksBootstrapFromCache(username);
      const existing = cached?.data.tasks.find((task) => task.id === taskId);
      const etag = existing ? concurrencyEtag(existing, opts) : opts?.ifMatch;
      if (!readBrowserOnline()) {
        await queueOfflineDelete(username, taskId, etag);
        return;
      }
      try {
        await deleteTask(taskId, { ...opts, ifMatch: etag });
        await removeTaskFromCache(username, taskId);
        await runner.flush();
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts);
        await queueOfflineDelete(username, taskId, etag);
      }
    },
    moveTaskToList: async (taskId, taskListId, opts) => {
      const existing = await resolveCachedTask(username, taskId, opts);
      if (!existing) {
        throw new Error(
          !readBrowserOnline() ? "Task not found in cache while offline" : "Task not found",
        );
      }
      if (!readBrowserOnline()) {
        return queueOfflineMove(username, taskId, taskListId, existing, opts);
      }
      const etag = concurrencyEtag(existing, opts);
      try {
        const task = await moveTask(taskId, taskListId, { ...opts, ifMatch: etag });
        await upsertTaskInCache(username, task, false);
        await runner.flush();
        return task;
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts);
        return queueOfflineMove(username, taskId, taskListId, existing, opts);
      }
    },
    listTaskListMembers: async (taskListId) => {
      if (readBrowserOnline()) {
        try {
          const members = await listTaskListMembers(taskListId);
          try {
            await writeCachedTaskListMembers(username, taskListId, members);
          } catch {
            // Cache only: the picker still has the live answer.
          }
          return { members, fromCache: false };
        } catch (error) {
          if (!isServerUnreachableError(error)) throw error;
        }
      }
      return { members: await readCachedTaskListMembers(username, taskListId), fromCache: true };
    },
    importTasks: async (icsText, opts) => {
      if (!readBrowserOnline()) {
        throw new Error(TASKS_IMPORT_OFFLINE_MESSAGE);
      }
      const result = await importTasksLive(icsText, opts);
      // The server has the tasks now. A failed cache write must not report
      // the import as failed: a retry would only say "Already in this list".
      // Sync brings the cache up to date later.
      for (const task of result.list) {
        try {
          await upsertTaskInCache(username, task, false);
        } catch {
          // Cache only.
        }
      }
      return result;
    },
    createTaskList: async (body, opts) => {
      if (!readBrowserOnline()) {
        if (opts?.requireServer) throw new Error(TASKS_IMPORT_OFFLINE_MESSAGE);
        return queueOfflineListCreate(username, body);
      }
      try {
        const list = await createTaskList(body, opts);
        await upsertTaskListInCache(username, list);
        await runner.flush();
        return list;
      } catch (error) {
        if (opts?.requireServer) throw error;
        rethrowUnlessOfflineQueue(error, opts);
        return queueOfflineListCreate(username, body);
      }
    },
    patchTaskList: async (taskListId, patch, opts) => {
      const isShareMutation = patch.shareWith !== undefined;
      const isOwnerTransfer = patch.groupSlug !== undefined;
      const cached = await readTasksBootstrapFromCache(username);
      const existing = cached?.data.taskLists.find((list) => list.id === taskListId);
      if (!existing) {
        throw new Error(
          !readBrowserOnline()
            ? "Task list not found in cache while offline"
            : "Task list not found",
        );
      }
      const queueOffline = async () => {
        if (isShareMutation) {
          throw new Error("Sharing changes require a connection.");
        }
        if (isOwnerTransfer) {
          throw new Error("Owner changes require a connection.");
        }
        return queueOfflineListPatch(username, taskListId, patch, existing);
      };
      if (!readBrowserOnline()) {
        return queueOffline();
      }
      try {
        const list = await patchTaskList(taskListId, patch, opts);
        await upsertTaskListInCache(username, list);
        await runner.flush();
        return list;
      } catch (error) {
        if (isShareMutation || isOwnerTransfer) throw error;
        rethrowUnlessOfflineQueue(error, opts);
        return queueOffline();
      }
    },
    searchSharePrincipals: (query) => searchCollectionSharePrincipals(query, username),
    deleteTaskList: async (taskListId, opts) => {
      if (!readBrowserOnline()) {
        await queueOfflineListDelete(username, taskListId, opts?.onDestroyRemoveContents);
        return;
      }
      try {
        await deleteTaskList(taskListId, opts);
        await removeTaskListFromCache(username, taskListId);
        if (opts?.onDestroyRemoveContents) {
          const cached = await readTasksBootstrapFromCache(username);
          if (cached) {
            for (const task of cached.data.tasks.filter(
              (entry) => entry.taskListId === taskListId,
            )) {
              await removeTaskFromCache(username, task.id);
            }
          }
        }
        await runner.flush();
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts);
        await queueOfflineListDelete(username, taskListId, opts?.onDestroyRemoveContents);
      }
    },
  };
}

const BOOTSTRAP_WRITE_LOCK_WAIT_MS = 10_000;

/**
 * Write the snapshot and the changes state it reflects as one step under the
 * outbox lock, so an inbound pull cannot interleave and leave a newer state
 * next to an older snapshot. Nothing is written when the lock stays busy, or
 * when the stored token is no longer the one this bootstrap started from: a
 * pull landed in between and that cache is newer than this snapshot.
 * `expectedStored` undefined skips that check. Returns whether the snapshot
 * was written.
 */
async function writeTasksSnapshotWithState(
  username: string,
  bootstrap: Awaited<ReturnType<typeof fetchTasksLiveBootstrap>>,
  changesState: string | null,
  expectedStored: string | null | undefined,
): Promise<boolean> {
  const write = async () => {
    if (expectedStored !== undefined) {
      const stored = await readTasksChangesState(username);
      if (stored !== expectedStored) return false;
    }
    await writeTasksBootstrapToCache(username, bootstrap);
    await writeTasksChangesState(username, changesState);
    return true;
  };
  try {
    return await withOutboxLock(TASKS_DOMAIN, username, write, {
      maxWaitMs: BOOTSTRAP_WRITE_LOCK_WAIT_MS,
    });
  } catch (error) {
    if (!isCrossTabLockTimeout(error)) throw error;
    return false;
  }
}

/** A cold load paints the list on screen first (#3271); see {@link fetchTasksHybridBootstrap}. */
export type TasksBootstrapLoadOptions = {
  firstListId?: string;
  onProgress?: (partial: Awaited<ReturnType<typeof fetchTasksLiveBootstrap>>) => void;
};

/**
 * The bootstrap: the cache when the server's state still matches it, else a snapshot
 * that replaces the cache. A snapshot reads the list on screen first and reports what
 * it has after each request (`options`), so the list paints before the other lists.
 */
export async function fetchTasksHybridBootstrap(
  options?: TasksBootstrapLoadOptions,
): Promise<Awaited<ReturnType<typeof fetchTasksLiveBootstrap>>> {
  const knownUsername = readOfflineTasksUsername();
  const expectedStored = knownUsername ? await readTasksChangesState(knownUsername) : undefined;
  // With a cache to reuse, one small read tells whether anything changed since it.
  // Without one, the snapshot reads its own state and this request is not needed.
  const changesState =
    knownUsername && expectedStored
      ? await readTasksState().then(
          (state) => state,
          () => null,
        )
      : null;
  // The server's list state is what the cache was last reconciled to: nothing changed,
  // so another tab (or this one a moment ago) already holds every list and task.
  // Only the account part (shared reads, no request) is taken fresh.
  if (knownUsername && changesState !== null && changesState === expectedStored) {
    const before = await readTasksBootstrapFromCache(knownUsername);
    if (before) {
      const account = await fetchTasksAccountPart();
      if (account.session.user.username === knownUsername) {
        // The flush moves queued creates from their local id to the server's, so the
        // cache is read after it.
        if (readBrowserOnline()) await runnerFor(knownUsername).flush();
        const cached = (await readTasksBootstrapFromCache(knownUsername)) ?? before;
        return {
          session: account.session,
          data: { ...cached.data, groups: account.groups ?? cached.data.groups },
        };
      }
    }
  }
  // The snapshot's state is read before its tasks: a change in between shows up again next pull.
  let painted = false;
  const onProgress = options?.onProgress;
  const { bootstrap, state: snapshotState } = await fetchTasksLiveBootstrapWithState({
    firstListId: options?.firstListId,
    onProgress:
      onProgress &&
      ((partial) => {
        painted = true;
        onProgress(partial);
      }),
  });
  const username = bootstrap.session.user.username;
  if (!username) {
    throw new Error("Tasks bootstrap missing username");
  }
  if (readBrowserOnline()) {
    await runnerFor(username).flush();
  }
  const written = await writeTasksSnapshotWithState(
    username,
    bootstrap,
    snapshotState,
    // Only meaningful when the remembered account is the one signing in.
    knownUsername === username ? expectedStored : undefined,
  );
  if (!written) {
    const cached = await readTasksBootstrapFromCache(username);
    if (cached) return cached;
  }
  if (painted) {
    // The list was on screen while the other lists loaded: a task changed then (here or
    // elsewhere) may be older in the snapshot. One pull from the snapshot's state brings
    // it in before the full list replaces what is shown.
    await syncTasksInbound(username, { waitForLock: true }).catch(() => undefined);
    return (await readTasksBootstrapFromCache(username)) ?? bootstrap;
  }
  return bootstrap;
}

export async function loadTasksBootstrapHybrid(
  options?: TasksBootstrapLoadOptions,
): Promise<Awaited<ReturnType<typeof fetchTasksLiveBootstrap>>> {
  if (!readBrowserOnline()) {
    const username = readOfflineTasksUsername();
    if (username) {
      const cached = await readTasksBootstrapFromCache(username);
      if (cached) return cached;
    }
    throw new OfflineNotCachedError("tasks");
  }

  return fetchTasksHybridBootstrap(options);
}

export function getTasksSyncRunner(username: string): ConnectivitySyncRunner<OutboxFlushResult> {
  return runnerFor(username);
}
