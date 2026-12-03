import { useCallback, useEffect, useState } from "react";
import type * as Y from "yjs";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  classifyRestores,
  newRestoreEntries,
  readRestoreEntries,
  restoreEntryKey,
} from "./restore-log";
import { type CollabRestoreEntry, VERSION_RESTORE_ORIGIN } from "./types";

export type CollabRestoreNotices = {
  /** Restores made by others while this browser was connected (a quiet toast each). */
  live: CollabRestoreEntry[];
  /** Restores this browser learned of after being offline (one notice listing them). */
  whileAway: CollabRestoreEntry[];
  /** The notices were shown; clears both lists. */
  dismiss: () => void;
};

/**
 * Restore notices as data (spec § UI behaviour, Notices; the toasts themselves are chunk
 * D). Entries the document held when the hook started are known; so are restores made in
 * this tab. A document opened with no local copy takes its first content as known too, so
 * a cold open never lists old restores as news.
 */
export function useCollabRestoreNotices(ydoc: Y.Doc | null): CollabRestoreNotices {
  const [lists, setLists] = useState<{
    live: CollabRestoreEntry[];
    whileAway: CollabRestoreEntry[];
  }>({ live: [], whileAway: [] });

  useEffect(() => {
    if (!ydoc) return;
    const seen = new Set(readRestoreEntries(ydoc).map(restoreEntryKey));
    let baselinePending = ydoc.store.clients.size === 0;
    let connectedSince = getConnectivitySnapshot() ? Date.now() : Number.POSITIVE_INFINITY;
    let wasOnline = getConnectivitySnapshot();
    const unsubscribe = subscribeBrowserOnline(() => {
      const online = getConnectivitySnapshot();
      if (online && !wasOnline) connectedSince = Date.now();
      if (!online) connectedSince = Number.POSITIVE_INFINITY;
      wasOnline = online;
    });
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      const fresh = newRestoreEntries(readRestoreEntries(ydoc), seen);
      for (const entry of fresh) seen.add(restoreEntryKey(entry));
      if (baselinePending || origin === VERSION_RESTORE_ORIGIN) {
        baselinePending = false;
        return;
      }
      if (fresh.length === 0) return;
      const split = classifyRestores(fresh, connectedSince);
      setLists((prev) => ({
        live: [...prev.live, ...split.live],
        whileAway: [...prev.whileAway, ...split.whileAway],
      }));
    };
    ydoc.on("update", onUpdate);
    return () => {
      ydoc.off("update", onUpdate);
      unsubscribe();
    };
  }, [ydoc]);

  const dismiss = useCallback(() => setLists({ live: [], whileAway: [] }), []);
  return { ...lists, dismiss };
}
