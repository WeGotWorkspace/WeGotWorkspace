import { useConnectivity } from "@/hooks/use-connectivity";
import { usePolledPendingIds } from "@/lib/offline/core/use-polled-pending-ids";
import { listPendingContactCardIds } from "@/lib/offline/contacts/contacts-offline-store";

/**
 * Ids of contact cards with unsynced local changes, for the list pending-sync dot.
 * Re-reads from the offline store on mount, on connectivity changes, whenever
 * `refreshKey` changes (e.g. after a bootstrap refresh), and on a light poll so
 * the badge clears once a queued mutation flushes.
 */
export function useContactsPendingSync(
  username: string | null | undefined,
  refreshKey?: number,
): ReadonlySet<string> {
  const { online } = useConnectivity();
  return usePolledPendingIds(username, listPendingContactCardIds, online, refreshKey);
}
