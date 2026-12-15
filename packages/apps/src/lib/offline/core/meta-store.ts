import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";

const MEMORY_META_SEPARATOR = "\u0000";

/**
 * Where a meta key lives. The in-memory database of an account holds the meta of every app that
 * is in mode `off`, so its keys carry the domain: copying or clearing one app's meta then needs
 * no list of which key belongs to whom. Durable keys stay as they always were.
 */
export function metaStorageKey(db: WgwOfflineDatabase, key: string, domain?: string): string {
  return db.inMemory && domain ? `${domain}${MEMORY_META_SEPARATOR}${key}` : key;
}

/** The domain and key a memory-database meta key stands for; null when it has no domain. */
export function splitMemoryMetaKey(stored: string): { domain: string; key: string } | null {
  const at = stored.indexOf(MEMORY_META_SEPARATOR);
  return at < 0 ? null : { domain: stored.slice(0, at), key: stored.slice(at + 1) };
}

/** Read a value from the generic `meta` key/value table. `domain` picks the storage backend. */
export async function readMeta(
  username: string,
  key: string,
  domain?: string,
): Promise<string | null> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), domain);
  const row = await db.meta.get(metaStorageKey(db, key, domain));
  return row?.value ?? null;
}

/** Write a value to the generic `meta` key/value table. `domain` picks the storage backend. */
export async function writeMeta(
  username: string,
  key: string,
  value: string,
  domain?: string,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), domain);
  await db.meta.put({ key: metaStorageKey(db, key, domain), value });
}
