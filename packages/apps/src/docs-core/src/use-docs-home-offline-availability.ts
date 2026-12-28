import { useCallback, useEffect, useMemo, useState } from "react";
import { hasDocsCollabOfflinePersistence } from "@/lib/offline/docs/docs-collab-offline-availability";
import {
  listDocsAvailability,
  normalizeDocsAvailabilityPath,
  readDocsAvailability,
} from "@/lib/offline/docs/docs-availability-store";
import { docsOutboxApiPath } from "@/lib/offline/docs/docs-outbox-flush";
import { listOutboxMutationsForDomain } from "@/lib/offline/core/outbox-store";
import { DOCS_DOMAIN } from "@/lib/offline/docs/docs-schema";
import {
  docsCollabRoomKey,
  hasDocsCollabPendingServerSave,
} from "@/lib/collab/docs-collab-persistence";
import {
  getDocsCollabSyncState,
  subscribeDocsCollabSyncState,
} from "@/text-editor-core/docs-collab/docs-collab-sync-registry";
import {
  snapshotDocsBodyQueue,
  subscribeDocsBodyRunState,
} from "@/lib/offline/docs/docs-body-run-state";
import type { DriveFile } from "@/lib/files/drive-models";

/** Row refreshes while a body sync runs: at most one per this many ms. */
const BODY_RUN_REFRESH_MS = 1500;

function fileApiPath(file: DriveFile): string | null {
  const path = file.apiPath?.trim();
  return path ? normalizeDocsAvailabilityPath(path) : null;
}

/** Resolves offline auto-sync availability state for Docs home rows. */
export function useDocsHomeOfflineAvailability(
  files: readonly DriveFile[],
  enabled: boolean,
  username: string | null | undefined,
): {
  offlineAvailableIds: ReadonlySet<string>;
  offlinePinnedIds: ReadonlySet<string>;
  offlinePendingSyncIds: ReadonlySet<string>;
  isResolving: boolean;
  /** False until the first pass for this user settled: the sets are empty then, not "nothing on device". */
  hasResolved: boolean;
  /** Paths this tab's body sync still has queued (keyed by `contentRunKey`), refreshed while it runs. */
  bodyRunQueued: ReadonlySet<string>;
  refresh: () => void;
} {
  const [offlineAvailableIds, setOfflineAvailableIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [offlinePinnedIds, setOfflinePinnedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [offlinePendingSyncIds, setOfflinePendingSyncIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [isResolving, setIsResolving] = useState(false);
  const [resolvedFor, setResolvedFor] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [bodyRunQueued, setBodyRunQueued] = useState<ReadonlySet<string>>(() => new Set());

  const fileKeys = useMemo(
    () => files.map((file) => `${file.id}:${file.apiPath ?? ""}`).join("|"),
    [files],
  );

  const refresh = useCallback(() => {
    setRefreshToken((value) => value + 1);
  }, []);

  useEffect(() => {
    return subscribeDocsCollabSyncState(() => {
      setRefreshToken((value) => value + 1);
    });
  }, []);

  // Each Doc the body sync stores drops its row's "syncing offline" badge now,
  // not when the whole run ends; at most one pass per interval while it runs.
  useEffect(() => {
    if (!username) {
      setBodyRunQueued(new Set());
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeDocsBodyRunState(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        setBodyRunQueued(snapshotDocsBodyQueue(username));
        setRefreshToken((value) => value + 1);
      }, BODY_RUN_REFRESH_MS);
    });
    // After subscribing, so a run that begins in between is not missed.
    setBodyRunQueued(snapshotDocsBodyQueue(username));
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [username]);

  useEffect(() => {
    if (!enabled || !username || files.length === 0) {
      setOfflineAvailableIds(new Set());
      setOfflinePinnedIds(new Set());
      setOfflinePendingSyncIds(new Set());
      setIsResolving(false);
      setResolvedFor(null);
      return;
    }

    let cancelled = false;
    setIsResolving(true);

    void (async () => {
      const pinnedPaths = new Set<string>();
      const availabilityRows = await listDocsAvailability(username);
      for (const row of availabilityRows) pinnedPaths.add(row.id);

      const outboxPendingPaths = new Set<string>();
      const outboxRows = await listOutboxMutationsForDomain(username, DOCS_DOMAIN);
      for (const row of outboxRows) {
        const path = docsOutboxApiPath(row);
        if (path) outboxPendingPaths.add(path);
      }

      const available = new Set<string>();
      const pinnedIds = new Set<string>();
      const pendingIds = new Set<string>();

      await Promise.all(
        files.map(async (file) => {
          const apiPath = fileApiPath(file);
          if (!apiPath) return;

          if (pinnedPaths.has(apiPath)) {
            pinnedIds.add(file.id);
          }

          const hasLocal = await hasDocsCollabOfflinePersistence(apiPath);
          if (hasLocal || pinnedPaths.has(apiPath)) {
            available.add(file.id);
          }

          const roomKey = docsCollabRoomKey(apiPath);
          const syncState = getDocsCollabSyncState(roomKey);
          const idbPending = await hasDocsCollabPendingServerSave(apiPath);
          if (syncState.pendingServerSave || idbPending || outboxPendingPaths.has(apiPath)) {
            pendingIds.add(file.id);
          }
        }),
      );

      if (!cancelled) {
        setOfflineAvailableIds(available);
        setOfflinePinnedIds(pinnedIds);
        setOfflinePendingSyncIds(pendingIds);
        setIsResolving(false);
        setResolvedFor(username);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, fileKeys, files, refreshToken, username]);

  return {
    offlineAvailableIds,
    offlinePinnedIds,
    offlinePendingSyncIds,
    isResolving,
    hasResolved: Boolean(username) && resolvedFor === username,
    bodyRunQueued,
    refresh,
  };
}

/**
 * Whether a row may open offline. The resolved set can lag a body that landed
 * since its last pass (background body sync stores one every few seconds), so
 * a row missing from it is checked on the device before the refusal.
 */
export function useDocsHomeOpenGuard({
  isOfflineListing,
  offlineAvailableIds,
  username,
  onUnavailable,
}: {
  isOfflineListing: boolean;
  offlineAvailableIds: ReadonlySet<string>;
  username: string | null | undefined;
  onUnavailable: () => void;
}) {
  return useCallback(
    async (file: DriveFile): Promise<boolean> => {
      if (!isOfflineListing || offlineAvailableIds.has(file.id)) {
        return true;
      }
      const apiPath = fileApiPath(file);
      if (apiPath && (await isDocsBodyOnDevice(username, apiPath))) return true;
      onUnavailable();
      return false;
    },
    [isOfflineListing, offlineAvailableIds, onUnavailable, username],
  );
}

async function isDocsBodyOnDevice(
  username: string | null | undefined,
  apiPath: string,
): Promise<boolean> {
  try {
    if (await hasDocsCollabOfflinePersistence(apiPath)) return true;
    return Boolean(username && (await readDocsAvailability(username, apiPath)));
  } catch {
    return false;
  }
}
