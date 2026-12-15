import { useEffect } from "react";
import { onDomainWiped } from "@/lib/offline/core/offline-wipe-announce";
import { useSharedInboundSync } from "@/lib/api/wgw/use-shared-inbound-sync";
import type { JmapInboundAdapter } from "@/lib/jmap-client/adapter/JmapInboundAdapter";
import { LIVE_ADAPTER_SOURCES, type LiveAdapterSourceName } from "./sources";
import { useLivePull } from "./use-live-pull";
import { usePushBackupPoll } from "./use-push-backup-poll";

/** The offline domain whose cache each adapter-pulled source writes. */
const OFFLINE_DOMAIN_OF_SOURCE: Record<LiveAdapterSourceName, string> = {
  Notes: "notes",
  Calendar: "calendars",
  Contacts: "contacts",
  MeetChat: "meet-chat",
};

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
  name: LiveAdapterSourceName,
  adapter: JmapInboundAdapter | null,
  { username, onSharedRound, afterRing, idleAnswer = false }: UseLiveSourceOptions,
): void {
  const source = LIVE_ADAPTER_SOURCES[name];

  useSharedInboundSync(adapter, source.seatApp, username, onSharedRound);

  // A domain wipe empties the cache under a cursor that still matches the server.
  useEffect(() => {
    if (!adapter) return;
    return onDomainWiped(OFFLINE_DOMAIN_OF_SOURCE[name], () => {
      void adapter.resyncAfterCacheWipe();
    });
  }, [adapter, name]);

  usePushBackupPoll(adapter, source.backup.intervalMs);

  useLivePull(name, ({ states, accountId }) => adapter?.syncIfStale(states, accountId), {
    enabled: adapter !== null,
    scope: adapter,
    idleAnswer,
    afterRing,
  });
}
