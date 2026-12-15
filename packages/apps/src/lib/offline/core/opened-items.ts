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

export async function readOpenedItemIds(username: string, app: StorageApp): Promise<Set<string>> {
  try {
    const raw = await readMeta(username, metaKey(app));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

/** Record that the user opened an item. Most recent last; the oldest drop past the cap. */
export async function markItemOpened(username: string, app: StorageApp, id: string): Promise<void> {
  if (!username || !id) return;
  if (storagePolicy(app, readStoragePolicyState()).mode !== "lean") return;
  const ids = [...(await readOpenedItemIds(username, app))].filter((existing) => existing !== id);
  ids.push(id);
  await writeMeta(username, metaKey(app), JSON.stringify(ids.slice(-MAX_OPENED_ITEMS)));
}
