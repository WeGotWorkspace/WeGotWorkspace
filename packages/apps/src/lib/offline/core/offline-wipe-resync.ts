import type { WipeResyncGate } from "@/lib/jmap-client/adapter/JmapInboundAdapter";
import { offlineDbForAccount } from "@/lib/offline/core/offline-db";

/**
 * The mark a wipe leaves in the account database: the live pull of that domain lists every
 * record again before it reads `/changes`, and removes the mark once that snapshot is stored.
 * The wipe's meta clear does not own it, so it stays. It lives in IndexedDB, so a tab that was
 * not open (or not syncing) when the wipe ran still sees it.
 */
export function wipeResyncKey(domain: string): string {
  return `wipe-resync:${domain}`;
}

/** A new token per wipe, so a wipe during a re-list is told apart from the one being served. */
export function newWipeResyncToken(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function wipeResyncGate(domain: string, accountKey: string): WipeResyncGate {
  const key = wipeResyncKey(domain);
  return {
    pending: async () => (await offlineDbForAccount(accountKey).meta.get(key))?.value ?? null,
    clear: async (token) => {
      const db = offlineDbForAccount(accountKey);
      await db.transaction("rw", db.meta, async () => {
        if ((await db.meta.get(key))?.value === token) await db.meta.delete(key);
      });
    },
  };
}
