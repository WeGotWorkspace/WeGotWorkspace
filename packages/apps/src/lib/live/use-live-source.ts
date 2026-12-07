import { useEffect, useMemo, useRef } from "react";
import { NO_PUSH_TYPES } from "@/lib/api/wgw/no-push-types";
import { useJmapStateChange } from "@/lib/api/wgw/use-jmap-state-change";
import { useSharedInboundSync } from "@/lib/api/wgw/use-shared-inbound-sync";
import type { JmapInboundAdapter } from "@/lib/jmap-client/adapter/JmapInboundAdapter";
import { LIVE_SOURCES, type LiveSourceName } from "./sources";
import { createRingCoalescer } from "./ring-coalescer";
import { usePushBackupPoll } from "./use-push-backup-poll";

export type UseLiveSourceOptions = {
  username: string | null | undefined;
  /** Runs in the non-syncing tabs after each round of the syncing tab: re-read the cache. */
  onSharedRound: () => void;
  /** Runs after each ring has been offered to the adapter (retry what this device still lacks). */
  afterRing?: () => void;
  /** What the listener answers while there is no adapter yet (default false). */
  idleAnswer?: boolean;
};

/**
 * The one hook of an adapter-pulled live source (#2586): the shared seat (one
 * syncing tab per browser), the backup poll while push is down, and the ring
 * listener, all read from the source's declaration in `LIVE_SOURCES`.
 * `adapter` is null until its first states loaded.
 */
export function useLiveSource(
  name: LiveSourceName,
  adapter: JmapInboundAdapter | null,
  { username, onSharedRound, afterRing, idleAnswer = false }: UseLiveSourceOptions,
): void {
  const source = LIVE_SOURCES[name];

  useSharedInboundSync(adapter, source.seatApp, username, onSharedRound);

  usePushBackupPoll(adapter, source.backup.intervalMs);

  const latestAfterRing = useRef(afterRing);
  useEffect(() => {
    latestAfterRing.current = afterRing;
  }, [afterRing]);

  const latestRing = useRef<{ states: Record<string, string>; accountId?: string }>({
    states: {},
  });
  const pull = useMemo(
    () =>
      adapter
        ? createRingCoalescer(
            () => adapter.syncIfStale(latestRing.current.states, latestRing.current.accountId),
            source.coalesce.minGapMs,
          )
        : null,
    [adapter, source.coalesce.minGapMs],
  );

  useJmapStateChange(adapter ? source.pushTypes : NO_PUSH_TYPES, async (states, accountId) => {
    if (!pull) return idleAnswer;
    latestRing.current = { states, accountId };
    const synced = await pull();
    latestAfterRing.current?.();
    return synced;
  });
}
