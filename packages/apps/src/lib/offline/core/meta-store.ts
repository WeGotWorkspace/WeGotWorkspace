import {
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";

/** Read a value from the generic `meta` key/value table. `domain` picks the storage backend. */
export async function readMeta(
  username: string,
  key: string,
  domain?: string,
): Promise<string | null> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), domain);
  const row = await db.meta.get(key);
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
  await db.meta.put({ key, value });
}
