import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { DOCS_HOME_EXTENSIONS } from "@/lib/files/docs-home-listing";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

/** Row refreshes while a body sync runs: at most one per this many ms. */
const BODY_RUN_REFRESH_MS = 1500;

function fileApiPath(file: DriveFile): string | null {
  const path = file.apiPath?.trim();
  return path ? normalizeDocsAvailabilityPath(path) : null;
}

const BODY_SYNC_EXTENSIONS: ReadonlySet<string> = new Set(DOCS_HOME_EXTENSIONS);

/** A file the Docs body sync fetches (Markdown, plain text): only those rows show its progress. */
function isBodySyncFile(file: DriveFile): boolean {
  const name = file.apiPath ?? file.title ?? "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 && BODY_SYNC_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** Keeps the current set when the new one has the same members: no render (#3270). */
function keepSameSet(next: ReadonlySet<string>) {
  return (prev: ReadonlySet<string>) => shareUnchanged(prev, next);
}

/** The rows' offline sets: stored on the device, pinned, and with a change not yet on the server. */
async function resolveDocsHomeOfflineSets(
  username: string,
  files: readonly DriveFile[],
): Promise<{ available: Set<string>; pinned: Set<string>; pending: Set<string> }> {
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
  const pinned = new Set<string>();
  const pending = new Set<string>();

  await Promise.all(
    files.map(async (file) => {
      const apiPath = fileApiPath(file);
      if (!apiPath) return;

      if (pinnedPaths.has(apiPath)) {
        pinned.add(file.id);
      }

      const hasLocal = await hasDocsCollabOfflinePersistence(apiPath);
      if (hasLocal || pinnedPaths.has(apiPath)) {
        available.add(file.id);
      }

      const roomKey = docsCollabRoomKey(apiPath);
      const syncState = getDocsCollabSyncState(roomKey);
      const idbPending = await hasDocsCollabPendingServerSave(apiPath);
      if (syncState.pendingServerSave || idbPending || outboxPendingPaths.has(apiPath)) {
        pending.add(file.id);
      }
    }),
  );
  return { available, pinned, pending };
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
  const [bodyRunQueued, setBodyRunQueued] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * Runs the pass again for the current files. A re-run renders nothing until its
   * sets are known, and nothing at all when they did not change: the body sync asks
   * for one every few seconds while it runs in the background (#3270).
   */
  const rerun = useRef<() => void>(() => undefined);

  const fileKeys = useMemo(
    () => files.map((file) => `${file.id}:${file.apiPath ?? ""}`).join("|"),
    [files],
  );
  // Sheets home (and a folder without documents) shows no body-sync progress: it
  // does not follow the Docs body run while that downloads in the background (#3270).
  const followsBodyRun = useMemo(() => files.some(isBodySyncFile), [files]);

  const refresh = useCallback(() => rerun.current(), []);

  useEffect(() => subscribeDocsCollabSyncState(() => rerun.current()), []);

  // Each Doc the body sync stores drops its row's "syncing offline" badge now,
  // not when the whole run ends; at most one pass per interval while it runs.
  useEffect(() => {
    if (!username || !followsBodyRun) {
      setBodyRunQueued(keepSameSet(new Set()));
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeDocsBodyRunState(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        setBodyRunQueued(keepSameSet(snapshotDocsBodyQueue(username)));
        rerun.current();
      }, BODY_RUN_REFRESH_MS);
    });
    // After subscribing, so a run that begins in between is not missed.
    setBodyRunQueued(keepSameSet(snapshotDocsBodyQueue(username)));
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [followsBodyRun, username]);

  useEffect(() => {
    if (!enabled || !username || files.length === 0) {
      rerun.current = () => undefined;
      setOfflineAvailableIds(keepSameSet(new Set()));
      setOfflinePinnedIds(keepSameSet(new Set()));
      setOfflinePendingSyncIds(keepSameSet(new Set()));
      setIsResolving(false);
      setResolvedFor(null);
      return;
    }

    let cancelled = false;
    let started = 0;
    let applied = 0;
    const resolve = async () => {
      const mine = ++started;
      const sets = await resolveDocsHomeOfflineSets(username, files);
      // Any pass newer than the one on screen lands, so frequent re-runs never starve it.
      if (cancelled || mine <= applied) return;
      applied = mine;
      // A re-run while a body sync lands usually finds the same sets: keep them.
      setOfflineAvailableIds(keepSameSet(sets.available));
      setOfflinePinnedIds(keepSameSet(sets.pinned));
      setOfflinePendingSyncIds(keepSameSet(sets.pending));
      setIsResolving(false);
      setResolvedFor(username);
    };
    rerun.current = () => void resolve();
    setIsResolving(true);
    void resolve();

    return () => {
      cancelled = true;
      rerun.current = () => undefined;
    };
  }, [enabled, fileKeys, files, username]);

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
export function useDocsHomeOpenGuard(args: {
  isOfflineListing: boolean;
  offlineAvailableIds: ReadonlySet<string>;
  username: string | null | undefined;
  onUnavailable: () => void;
}) {
  // Read when a file is opened: a Doc landing offline then does not change the guard,
  // which would re-render every memoised list row of Docs home (#3270).
  const latest = useRef(args);
  useLayoutEffect(() => {
    latest.current = args;
  });
  return useCallback(async (file: DriveFile): Promise<boolean> => {
    const { isOfflineListing, offlineAvailableIds, username, onUnavailable } = latest.current;
    if (!isOfflineListing || offlineAvailableIds.has(file.id)) {
      return true;
    }
    const apiPath = fileApiPath(file);
    if (apiPath && (await isDocsBodyOnDevice(username, apiPath))) return true;
    onUnavailable();
    return false;
  }, []);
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
