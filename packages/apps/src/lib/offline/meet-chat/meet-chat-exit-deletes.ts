import { offlineAccountKeyFromUsername } from "@/lib/offline/core/offline-db";

/**
 * Chat deletes sent while the page was being left (#1794). The request goes
 * out with `keepalive`, but the page is gone before the answer, or before any
 * IndexedDB write settles: a reload served from the service worker replaces it
 * at once. `localStorage` is written synchronously and survives the unload, so
 * the next page reads the ids here, shows the messages as deleted and queues
 * the deletes for a replay (a delete of a gone message counts as done).
 */
function storageKey(username: string): string {
  return `wgw:meet-chat:exit-deletes:${offlineAccountKeyFromUsername(username)}`;
}

function readIds(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Remember a delete sent on page exit. Synchronous, so it lands before the page goes. */
export function rememberExitChatDelete(username: string, messageId: string): void {
  const key = storageKey(username);
  try {
    const ids = readIds(key);
    if (!ids.includes(messageId)) localStorage.setItem(key, JSON.stringify([...ids, messageId]));
  } catch {
    // No storage: the inbound pull still learns of the delete, only later.
  }
}

/** The remembered ids, cleared: the caller owns them now. */
export function takeExitChatDeletes(username: string): string[] {
  const key = storageKey(username);
  const ids = readIds(key);
  if (ids.length === 0) return [];
  try {
    localStorage.removeItem(key);
  } catch {
    // Cleared or not, applying the same ids twice queues the same delete twice: harmless.
  }
  return ids;
}
