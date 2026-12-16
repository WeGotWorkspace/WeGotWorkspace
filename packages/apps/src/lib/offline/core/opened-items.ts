/**
 * The items a user opened on this device, per app (#2642). `lean` keeps them even
 * outside its recent window. Stored in the account's `meta` table, so it is wiped
 * with the account data, and nothing is recorded unless the app is `lean`:
 * `off` writes nothing and `full` keeps everything anyway.
 */
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import {
  readStoragePolicyState,
  storagePolicy,
  type StorageApp,
} from "@/lib/offline/core/storage-policy";

/** Newest opened items kept per app; older ones fall back to the window. */
export const MAX_OPENED_ITEMS = 500;

function metaKey(app: StorageApp): string {
  return `storage:opened:${app}`;
}

async function readOpenedList(username: string, app: StorageApp): Promise<string[] | null> {
  try {
    const raw = await readMeta(username, metaKey(app));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return null;
  }
}

export async function readOpenedItemIds(username: string, app: StorageApp): Promise<Set<string>> {
  return new Set((await readOpenedList(username, app)) ?? []);
}

/** Record that the user opened an item. Most recent last; the oldest drop past the cap. */
export async function markItemOpened(username: string, app: StorageApp, id: string): Promise<void> {
  if (!username || !id) return;
  if (storagePolicy(app, readStoragePolicyState()).mode !== "lean") return;
  const stored = await readOpenedList(username, app);
  // A failed read leaves the stored list as it is: writing back an empty one would drop every id.
  if (stored === null) return;
  const ids = stored.filter((existing) => existing !== id);
  ids.push(id);
  await writeMeta(username, metaKey(app), JSON.stringify(ids.slice(-MAX_OPENED_ITEMS)));
}
