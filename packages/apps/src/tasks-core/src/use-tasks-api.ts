import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { createElement } from "react";
import { Check } from "lucide-react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { useHybridBootstrap } from "@/lib/live/use-hybrid-bootstrap";
import {
  createHybridTasksOperations,
  getTasksSyncRunner,
} from "@/lib/offline/tasks/tasks-hybrid-operations";
import { readTasksBootstrapFromCache } from "@/lib/offline/tasks/tasks-offline-store";
import {
  notifyTasksBootstrapUpdated,
  subscribeTasksBootstrapUpdated,
} from "@/lib/offline/tasks/tasks-bootstrap-sync";
import { syncTasksInbound } from "@/lib/offline/tasks/tasks-inbound-sync";
import {
  readOfflineTasksUsername,
  resolveTasksOfflineUsername,
} from "@/lib/offline/core/offline-session";
import { setTasksSyncConflictListener } from "@/lib/offline/tasks/tasks-sync-conflicts";
import { subscribeTaskWriteRefused } from "@/lib/offline/tasks/tasks-refused-write";
import { useOfflineConflictQueue } from "@/lib/offline/core/use-offline-conflict-queue";
import { useOfflineReconnectFlush } from "@/hooks/use-offline-reconnect-flush";
import { defaultTasksLabels } from "@/tasks-core/src/tasks-labels";
import type { TasksAPIOperations, TasksUIData } from "@/lib/models/tasks-types";
import type { TasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import { useTasksLiveInbound } from "@/lib/offline/tasks/use-tasks-live-inbound";
import {
  createDefaultTasksApiSource,
  type TasksApiSource,
} from "@/tasks-core/src/tasks-api-source";

export type UseTasksAPIOptions = {
  /**
   * The list the route opens (#3271): a cold load reads it first and paints it
   * before the other lists. Only the first load uses it.
   */
  firstListId?: string;
  onSyncConflict?: (taskIds: string[]) => void;
  /** The server refused a queued write for good; the task shows the server copy again. */
  onWriteRefused?: (taskId: string) => void;
};

const WRITES = [
  "createTask",
  "patchTask",
  "deleteTask",
  "moveTaskToList",
  "createTaskList",
  "patchTaskList",
  "deleteTaskList",
  "importTasks",
] as const;

/** The same operations; a write sets `edited` and is tracked in `inFlight` until it settles. */
function markEdits(
  operations: TasksAPIOperations,
  edited: MutableRefObject<boolean>,
  inFlight: Set<Promise<unknown>>,
): TasksAPIOperations {
  const marked: TasksAPIOperations = { ...operations };
  for (const name of WRITES) {
    const write = operations[name] as ((...args: unknown[]) => unknown) | undefined;
    if (!write) continue;
    (marked as Record<string, unknown>)[name] = (...args: unknown[]) => {
      edited.current = true;
      const result = write(...args);
      const tracked = Promise.resolve(result).finally(() => inFlight.delete(tracked));
      inFlight.add(tracked);
      tracked.catch(() => {});
      return result;
    };
  }
  return marked;
}

export function useTasksAPI(source?: TasksApiSource, options?: UseTasksAPIOptions) {
  const { online } = useConnectivity();
  const resolvedSource = useMemo(() => source ?? createDefaultTasksApiSource(), [source]);
  const placeholderData = useMemo<TasksUIData>(
    () => ({
      taskLists: [],
      tasks: [],
    }),
    [],
  );

  // Kept from the first render: a new view must not start the load again.
  const [firstListId] = useState(options?.firstListId);
  // A write made while the other lists load: later progress would put back the
  // snapshot's older copy of what it changed, so progress stops (the final result stays).
  const editedDuringLoad = useRef(false);
  const writesInFlight = useRef(new Set<Promise<unknown>>()).current;
  const runBootstrap = useCallback(
    (onProgress?: (partial: TasksAppBootstrap) => void) => {
      editedDuringLoad.current = false;
      const loaded = resolvedSource.loadBootstrap(
        onProgress
          ? {
              firstListId,
              onProgress: (partial) => {
                if (!editedDuringLoad.current) onProgress(partial);
              },
            }
          : undefined,
      );
      if (!onProgress) return loaded;
      // The snapshot was read before the edit and the inbound pull does nothing when
      // storage is off, so the final result would put the old copy back. Read again,
      // after this tab's writes have settled, until a read ran with no write started
      // during it (the list stays editable while it runs).
      return loaded.then(async (first) => {
        let result = first;
        while (editedDuringLoad.current) {
          editedDuringLoad.current = false;
          await Promise.allSettled([...writesInFlight]);
          result = await resolvedSource.loadBootstrap();
        }
        return result;
      });
    },
    [resolvedSource, firstListId, writesInFlight],
  );
  const readCache = useCallback(async () => {
    const username = readOfflineTasksUsername();
    if (!username) return null;
    return readTasksBootstrapFromCache(username);
  }, []);

  const { phase, error, data, load, successVersion, patchBootstrap, complete } = useHybridBootstrap(
    {
      load: runBootstrap,
      readCache,
    },
  );
  // The list is on screen and the other lists are still loading (#3271).
  const loadingRest = phase === "ready" && !complete;

  const [listRefreshing, setListRefreshing] = useState(false);
  const [bootstrapRevision, setBootstrapRevision] = useState(0);
  const { show, showError } = useAppToast();

  const operations = useMemo(() => {
    const fromSource = resolvedSource.createOperations(data ?? undefined);
    if (fromSource) return markEdits(fromSource, editedDuringLoad, writesInFlight);
    const username = resolveTasksOfflineUsername(data?.session.user.username);
    if (!username) return undefined;
    return markEdits(createHybridTasksOperations(username), editedDuringLoad, writesInFlight);
  }, [resolvedSource, data, writesInFlight]);

  const offlineUsername = useMemo(
    () => resolveTasksOfflineUsername(data?.session.user.username),
    [data?.session.user.username],
  );

  useOfflineConflictQueue({
    setListener: setTasksSyncConflictListener,
    onConflicts: options?.onSyncConflict,
  });

  const patchFromCache = useCallback(async () => {
    if (!offlineUsername) return;
    const cached = await readTasksBootstrapFromCache(offlineUsername);
    if (cached) {
      patchBootstrap(() => cached);
      setBootstrapRevision((revision) => revision + 1);
    }
  }, [offlineUsername, patchBootstrap]);

  const onWriteRefused = options?.onWriteRefused;
  useEffect(() => {
    if (!offlineUsername) return;
    return subscribeTaskWriteRefused(({ username, taskId, title, reason, parked }) => {
      if (username !== offlineUsername) return;
      onWriteRefused?.(taskId);
      void patchFromCache();
      // A parked write is in the rescue dialog instead.
      if (!parked)
        showError(
          defaultTasksLabels.taskWriteRefused(title || defaultTasksLabels.untitledTask, reason),
        );
    });
  }, [offlineUsername, onWriteRefused, patchFromCache, showError]);

  const reconnectSyncing = useOfflineReconnectFlush({
    // Not before the snapshot is in: a pull with no stored state would read a second one.
    enabled: Boolean(offlineUsername) && complete,
    flush: async () => {
      if (!offlineUsername) return;
      await getTasksSyncRunner(offlineUsername).flush();
      if (wgwLiveApiEnabled()) {
        // Server changes made while offline land before the cache is re-read.
        // A failed pull leaves the cache as it is; the poll tries again.
        await syncTasksInbound(offlineUsername, { waitForLock: true }).catch(() => undefined);
      }
      await patchFromCache();
      notifyTasksBootstrapUpdated(offlineUsername);
    },
  });

  // Another tab pulled or flushed into the shared cache (#1815).
  useEffect(() => {
    if (!offlineUsername) return;
    return subscribeTasksBootstrapUpdated(offlineUsername, () => {
      void patchFromCache().catch(() => undefined);
    });
  }, [offlineUsername, patchFromCache]);

  useTasksLiveInbound({
    username: offlineUsername,
    // Not before the snapshot is in: a pull with no stored state would read a second one.
    enabled: online && phase === "ready" && complete && wgwLiveApiEnabled(),
    patchFromCache,
  });

  const refreshList = useCallback(() => {
    if (listRefreshing || loadingRest) return;
    setListRefreshing(true);
    void resolvedSource
      .loadBootstrap()
      .then((next) => {
        patchBootstrap(() => next);
        setBootstrapRevision((revision) => revision + 1);
        if (offlineUsername) notifyTasksBootstrapUpdated(offlineUsername);
        show(defaultTasksLabels.toastListUpdated, {
          icon: createElement(Check, { className: "size-4" }),
        });
      })
      .catch(() => {
        showError(defaultTasksLabels.toastListRefreshFailed);
      })
      .finally(() => {
        setListRefreshing(false);
      });
  }, [
    listRefreshing,
    loadingRest,
    offlineUsername,
    patchBootstrap,
    resolvedSource,
    show,
    showError,
  ]);

  return {
    phase,
    error,
    retry: load,
    successVersion,
    bootstrapRevision,
    // First paint only. A reconnect keeps the cached list and spins the refresh icon (#1532).
    listLoading: phase === "loading",
    // The refresh control spins while the other lists load, as on a reconnect.
    listRefreshing: listRefreshing || reconnectSyncing || loadingRest,
    loadingRest,
    refreshList,
    session: data?.session ?? mockWorkspaceSession,
    data: data?.data ?? placeholderData,
    operations,
    offlineUsername,
    reloadFromCache: patchFromCache,
  };
}
