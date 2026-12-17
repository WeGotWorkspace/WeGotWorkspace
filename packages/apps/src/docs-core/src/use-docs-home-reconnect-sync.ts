import { useCallback, useEffect, useRef } from "react";
import { useOnReconnect } from "@/hooks/use-connectivity";
import { useOfflineReconnectFlush } from "@/hooks/use-offline-reconnect-flush";
import { getDocsSyncRunner } from "@/lib/offline/docs/docs-sync-runner";
import { getDriveSyncRunner } from "@/lib/offline/drive/drive-hybrid-operations";

type FlushTally = { flushed: number; failed: number };

/** Rows sent since the reconnect, and whether each runner's latest run was clean (unset: not run yet). */
type ReconnectTally = {
  flushed: number;
  clean: { docs?: boolean; drive?: boolean };
};

const emptyTally = (): ReconnectTally => ({ flushed: 0, clean: {} });

type DocsHomeReconnectSync = {
  /** True while this home's reconnect flush runs. */
  syncing: boolean;
  /** Whether the queued changes since the last reconnect all reached the server. */
  landed: () => boolean;
};

/**
 * Docs home's reconnect flush of the Docs outbox (editor creates) and the
 * Drive outbox (home writes), for the "Changes synced" toast.
 *
 * Every Docs page also sends both queues at once on reconnect (use-docs-api),
 * while this flush waits a random spread first (#2288). By then the queue is
 * usually empty, so this flush's own result says nothing. It counts every
 * flush run that ends after the reconnect instead, whoever started it.
 */
export function useDocsHomeReconnectSync(
  offlineUsername: string | null | undefined,
  afterFlush: () => Promise<void>,
): DocsHomeReconnectSync {
  const tallyRef = useRef<ReconnectTally>(emptyTally());

  useEffect(() => {
    if (!offlineUsername) return undefined;
    const add = (runner: "docs" | "drive") => (result: FlushTally | undefined) => {
      const tally = tallyRef.current;
      // Only a runner's latest run counts as clean or not: a later run that
      // sent the rows an earlier one failed on clears that failure. No result
      // (the task threw, or the cross-tab lock timed out) is not clean.
      tally.clean[runner] = result ? result.failed === 0 : false;
      if (result) tally.flushed += result.flushed;
    };
    const stopDocs = getDocsSyncRunner(offlineUsername).onSettled(add("docs"));
    const stopDrive = getDriveSyncRunner(offlineUsername).onSettled(add("drive"));
    return () => {
      stopDocs();
      stopDrive();
    };
  }, [offlineUsername]);

  // A new reconnect starts a new count. The edge fires before any flush it
  // starts can end, so no run of this reconnect is missed.
  useOnReconnect(
    useCallback(() => {
      tallyRef.current = emptyTally();
    }, []),
  );

  const syncing = useOfflineReconnectFlush({
    enabled: Boolean(offlineUsername),
    flush: async () => {
      if (!offlineUsername) return;
      // Docs first: a kept-both create retargets the Drive rows that follow it.
      // Each joins a run already going, or sends what is still queued.
      await getDocsSyncRunner(offlineUsername).flush();
      await getDriveSyncRunner(offlineUsername).flush();
    },
    afterFlush,
  });

  const landed = useCallback(() => {
    const { flushed, clean } = tallyRef.current;
    return flushed > 0 && clean.docs !== false && clean.drive !== false;
  }, []);

  return { syncing, landed };
}
