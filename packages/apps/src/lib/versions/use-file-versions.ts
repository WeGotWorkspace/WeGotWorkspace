import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FILE_VERSIONS_PAGE_SIZE } from "@/lib/api/wgw/file-versions";
import { useLivePull } from "@/lib/live/use-live-pull";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  liveFileVersionsSource,
  type FileVersionsSource,
} from "@/lib/versions/file-versions-source";
import {
  listLocalCheckpoints,
  loadFileHistoryPage,
  readLocalCheckpointContent,
  readVersionContent,
  type LocalCheckpoint,
} from "@/lib/versions/offline-file-history";
import { subscribeOfflineVersionChanges } from "@/lib/versions/offline-version-events";
import type { FileVersion } from "@/lib/versions/types";

/**
 * History data of one file for the history panel (Epic #2399, chunk D reads
 * it; no UI here). Online it lists the server's versions and fills the
 * offline cache of offline files; offline it lists the cached versions. Both
 * add the checkpoints this device made that are not uploaded yet. A
 * `FileVersion` push (another tab or device saved, named or restored) reloads
 * the range already shown while the panel is open (#3225), so loaded pages and
 * the selected version stay.
 */
export type UseFileVersionsOptions = {
  /** Drive path of the file, to tell whether it is available offline. */
  path?: string | null;
  /** Defaults to the JMAP methods; stories pass `mockFileVersionsSource`. */
  source?: FileVersionsSource;
  /** Load only while true (the panel is open). Default true. */
  enabled?: boolean;
};

export type FileVersionsState = {
  status: "idle" | "loading" | "ready" | "error";
  error: unknown;
  /** Server versions, newest `effectiveTime` first (cached ones while offline). */
  versions: FileVersion[];
  /** Checkpoints made on this device that the server does not have yet. */
  localCheckpoints: LocalCheckpoint[];
  /** The browser has no connection: older versions are "Available when online". */
  offline: boolean;
  /** `cache` while the list comes from the offline cache. */
  source: "server" | "cache" | null;
  /** Content of these versions can be read offline. */
  offlineContentIds: ReadonlySet<string>;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
  /** A server version's text; null when it is only on the server and the browser is offline. */
  readContent: (versionId: string) => Promise<string | null>;
  /** A local checkpoint's text. */
  readCheckpointContent: (checkpointId: string) => Promise<string | null>;
};

type Loaded = Pick<
  FileVersionsState,
  "versions" | "source" | "offlineContentIds" | "hasMore" | "status" | "error"
> & { nextCursor: string | null };

const EMPTY: Loaded = {
  versions: [],
  source: null,
  offlineContentIds: new Set(),
  hasMore: false,
  nextCursor: null,
  status: "idle",
  error: null,
};

export function useFileVersions(
  nodeId: string | null | undefined,
  options: UseFileVersionsOptions = {},
): FileVersionsState {
  const { path = null, source = liveFileVersionsSource, enabled = true } = options;
  const online = useSyncExternalStore(subscribeBrowserOnline, getConnectivitySnapshot, () => true);
  const [loaded, setLoaded] = useState<Loaded>(EMPTY);
  const [localCheckpoints, setLocalCheckpoints] = useState<LocalCheckpoint[]>([]);
  const generation = useRef(0);
  const localGeneration = useRef(0);

  // Kept in step with every update, so a push never reads a shorter, stale list.
  const loadedRef = useRef(loaded);
  const update = useCallback((next: Loaded | ((prev: Loaded) => Loaded)) => {
    loadedRef.current = typeof next === "function" ? next(loadedRef.current) : next;
    setLoaded(loadedRef.current);
  }, []);

  /**
   * `keepRange` reloads quietly (a push): from position 0 until every server
   * version already shown is listed again, however many a new one pushed down.
   */
  const loadFirstPage = useCallback(
    async (keepRange = false) => {
      if (!nodeId || !enabled) return;
      const run = ++generation.current;
      const shown = loadedRef.current;
      const shownIds =
        keepRange && shown.source === "server" ? shown.versions.map((v) => v.versionId) : [];
      const limit = keepRange ? Math.max(FILE_VERSIONS_PAGE_SIZE, shownIds.length) : undefined;
      if (!keepRange) update((prev) => ({ ...prev, status: "loading", error: null }));
      try {
        let page = await loadFileHistoryPage({
          file: { nodeId, path },
          before: null,
          online,
          source,
          ...(limit ? { limit } : {}),
        });
        // A quiet reload of a server list never swaps it for the offline cache.
        if (keepRange && shown.source === "server" && page.source !== "server") return;
        if (page.source === "server" && shownIds.length > 0) {
          let versions = page.versions;
          let nextBefore = page.nextBefore;
          const missing = () => {
            const listed = new Set(versions.map((v) => v.versionId));
            return shownIds.some((id) => !listed.has(id));
          };
          while (nextBefore !== null && missing()) {
            if (run !== generation.current) return;
            const more = await loadFileHistoryPage({
              file: { nodeId, path },
              before: nextBefore,
              online,
              source,
            });
            // A page the server could not answer would end the list early.
            if (more.source !== "server") return;
            versions = appendNew(versions, more.versions);
            nextBefore = more.nextBefore;
          }
          page = { ...page, versions, nextBefore };
        }
        if (run !== generation.current) return;
        update({
          versions: page.versions,
          source: page.source,
          offlineContentIds: page.offlineContentIds,
          hasMore: page.nextBefore !== null,
          nextBefore: page.nextBefore,
          status: "ready",
          error: null,
        });
      } catch (error) {
        // A failed quiet reload keeps the list that was fine.
        if (run === generation.current && !keepRange) {
          update((prev) => ({ ...prev, status: "error", error }));
        }
      }
    },
    [enabled, nodeId, online, path, source, update],
  );

  const loadLocal = useCallback(async () => {
    if (!nodeId || !enabled) return;
    const run = ++localGeneration.current;
    const rows = await listLocalCheckpoints(nodeId);
    // A slow read for the previous file must not overwrite the current one.
    if (run === localGeneration.current) setLocalCheckpoints(rows);
  }, [enabled, nodeId]);

  useEffect(() => {
    update(EMPTY);
    setLocalCheckpoints([]);
    void loadFirstPage();
    void loadLocal();
  }, [loadFirstPage, loadLocal, update]);

  useEffect(
    () =>
      subscribeOfflineVersionChanges((changed) => {
        if (changed !== nodeId) return;
        void loadLocal();
        if (online) void loadFirstPage();
      }),
    [loadFirstPage, loadLocal, nodeId, online],
  );

  // Only the live source has a push state; stories and tests pass their own source.
  useLivePull(
    "Versions",
    async () => {
      await loadFirstPage(true);
    },
    { enabled: enabled && !!nodeId && online && source === liveFileVersionsSource, scope: nodeId },
  );

  const loadMore = useCallback(async () => {
    if (!nodeId || !loaded.nextCursor || loaded.source !== "server") return;
    const run = generation.current;
    const page = await loadFileHistoryPage({
      file: { nodeId, path },
      cursor: loaded.nextCursor,
      online,
      source,
    });
    if (run !== generation.current) return;
    update((prev) => ({
      ...prev,
      // Pages are positions: a version sealed meanwhile shifts the list by one.
      versions: appendNew(prev.versions, page.versions),
      hasMore: page.nextBefore !== null,
      nextBefore: page.nextBefore,
    }));
  }, [loaded.nextBefore, loaded.source, nodeId, online, path, source, update]);

  const refresh = useCallback(async () => {
    await Promise.all([loadFirstPage(), loadLocal()]);
  }, [loadFirstPage, loadLocal]);

  const readContent = useCallback(
    (versionId: string) => readVersionContent({ versionId, online, source }),
    [online, source],
  );

  return {
    status: loaded.status,
    error: loaded.error,
    versions: loaded.versions,
    localCheckpoints,
    offline: !online,
    source: loaded.source,
    offlineContentIds: loaded.offlineContentIds,
    hasMore: loaded.hasMore,
    loadMore,
    refresh,
    readContent,
    readCheckpointContent: readLocalCheckpointContent,
  };
}

function appendNew(current: FileVersion[], page: FileVersion[]): FileVersion[] {
  const seen = new Set(current.map((version) => version.versionId));
  return [...current, ...page.filter((version) => !seen.has(version.versionId))];
}
