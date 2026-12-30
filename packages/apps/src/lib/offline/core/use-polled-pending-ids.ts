import { useCallback, useEffect, useRef, useState } from "react";

export const PENDING_IDS_POLL_INTERVAL_MS = 4000;

const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

/** True when both sets hold the same ids. */
export function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * Ids with unsynced local changes, for an app's pending-sync mark.
 * Re-reads `listIds` on mount, when `online` or `refreshKey` changes, and on a
 * light poll so the mark clears once a queued mutation flushes. An unchanged
 * read keeps the previous set, so consumers do not re-derive on every poll.
 *
 * `listIds` must be stable (a module function or a memoized callback).
 */
export function usePolledPendingIds(
  username: string | null | undefined,
  listIds: (username: string) => Promise<Iterable<string>>,
  online: boolean,
  refreshKey?: number,
): ReadonlySet<string> {
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const latestRead = useRef(0);

  const refresh = useCallback(async () => {
    // A read that started before a later one must not overwrite its result.
    const read = ++latestRead.current;
    if (!username) {
      setPendingIds(EMPTY_IDS);
      return;
    }
    try {
      const ids = new Set(await listIds(username));
      if (read !== latestRead.current) return;
      setPendingIds((prev) => (sameIdSet(prev, ids) ? prev : ids));
    } catch {
      // Keep the last known state if the offline store read fails.
    }
  }, [username, listIds]);

  useEffect(() => {
    void refresh();
    if (typeof window === "undefined") return;
    const intervalId = window.setInterval(() => void refresh(), PENDING_IDS_POLL_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [refresh, online, refreshKey]);

  return pendingIds;
}
