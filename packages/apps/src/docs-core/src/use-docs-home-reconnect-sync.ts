import { useCallback, useEffect, useRef } from "react";
import { useOnReconnect } from "@/hooks/use-connectivity";
import { useOfflineReconnectFlush } from "@/hooks/use-offline-reconnect-flush";
import { getDocsSyncRunner } from "@/lib/offline/docs/docs-sync-runner";
import { getDriveSyncRunner } from "@/lib/offline/drive/drive-hybrid-operations";

type FlushTally = { flushed: number; failed: number };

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
  const tallyRef = useRef<FlushTally>({ flushed: 0, failed: 0 });

  useEffect(() => {
    if (!offlineUsername) return undefined;
    const add = (result: FlushTally | undefined) => {
      if (!result) return;
      tallyRef.current.flushed += result.flushed;
      tallyRef.current.failed += result.failed;
    };
    const stopDocs = getDocsSyncRunner(offlineUsername).onSettled(add);
    const stopDrive = getDriveSyncRunner(offlineUsername).onSettled(add);
    return () => {
      stopDocs();
      stopDrive();
    };
  }, [offlineUsername]);

  // A new reconnect starts a new count. The edge fires before any flush it
  // starts can end, so no run of this reconnect is missed.
  useOnReconnect(
    useCallback(() => {
      tallyRef.current = { flushed: 0, failed: 0 };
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

  const landed = useCallback(
    () => tallyRef.current.flushed > 0 && tallyRef.current.failed === 0,
    [],
  );

  return { syncing, landed };
}
