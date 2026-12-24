import { useEffect } from "react";
import { offlineAccountKeyFromUsername } from "@/lib/offline/core/offline-db";
import { onDomainWiped } from "@/lib/offline/core/offline-wipe-announce";
import { wipeResyncGate } from "@/lib/offline/core/offline-wipe-resync";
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
  // The wipe leaves a mark in the account database; every round reads it, so a tab that is not
  // syncing, or that opened after the wipe, still lists everything on its next round.
  useEffect(() => {
    if (!adapter || !username) return;
    const domain = OFFLINE_DOMAIN_OF_SOURCE[name];
    const gate = wipeResyncGate(domain, offlineAccountKeyFromUsername(username));
    adapter.setWipeResyncGate(gate);
    const stop = onDomainWiped(domain, () => {
      void adapter.resyncAfterCacheWipe();
    });
    // A wipe that ran before this adapter existed: sync now instead of waiting for a push.
    void gate
      .pending()
      .then((mark) => (mark === null ? false : adapter.resyncAfterCacheWipe()))
      .catch(() => false);
    return () => {
      stop();
      adapter.setWipeResyncGate(null);
    };
  }, [adapter, name, username]);

  usePushBackupPoll(adapter, source.backup.intervalMs);

  useLivePull(name, ({ states, accountId }) => adapter?.syncIfStale(states, accountId), {
    enabled: adapter !== null,
    scope: adapter,
    idleAnswer,
    afterRing,
  });
}
