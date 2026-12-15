import { useEffect } from "react";
import { markItemOpened } from "@/lib/offline/core/opened-items";
import { resolveOfflineUsername } from "@/lib/offline/core/offline-account";
import type { StorageApp } from "@/lib/offline/core/storage-policy";

/**
 * Tells the storage policy the user opened an item, so `lean` keeps it outside its
 * recent window (#2642). Renders nothing; a failed write is not an error.
 */
export function useMarkItemOpened(
  app: StorageApp,
  username: string | null | undefined,
  id: string | null | undefined,
): void {
  useEffect(() => {
    if (!username || !id) return;
    void markItemOpened(username, app, id).catch(() => undefined);
  }, [app, username, id]);
}

const SESSION_DOMAIN: Partial<Record<StorageApp, string>> = {
  calendar: "calendars",
};

/** Same as {@link useMarkItemOpened}, for a caller that holds the session username only. */
export function useMarkSessionItemOpened(
  app: StorageApp,
  sessionUsername: string | undefined,
  id: string | null | undefined,
): void {
  useMarkItemOpened(app, resolveOfflineUsername(SESSION_DOMAIN[app] ?? app, sessionUsername), id);
}
