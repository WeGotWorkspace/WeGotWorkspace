import { liveQuery } from "dexie";
import { useSyncExternalStore } from "react";
import type { WgwOfflineDatabase } from "@/lib/offline/core/offline-db";
import {
  appForOfflineDomain,
  STORAGE_APPS,
  type StorageApp,
} from "@/lib/offline/core/storage-policy";

/**
 * What an app in mode `off` holds only in this tab's memory (#2642): outbox rows that wait for
 * the server and collab rooms with a save the server has not seen. Closing the tab loses them,
 * so the state reads "not saved until online". This module is only the state; it renders
 * nothing. The UI that shows it belongs to the settings and shell work (chunk F).
 */

type Listener = () => void;

/** Per app, the counts by source (`outbox:<account>`, `collab`). */
const sources = new Map<StorageApp, Map<string, number>>();
const listeners = new Set<Listener>();
const snapshots = new Map<StorageApp, UnsavedInMemory>();

export type UnsavedInMemory = {
  /** Outbox rows plus collab rooms that exist only in this tab. */
  count: number;
  /** True when closing the tab would lose a change. */
  hasUnsaved: boolean;
};

const NONE: UnsavedInMemory = { count: 0, hasUnsaved: false };

function recompute(app: StorageApp): void {
  const total = [...(sources.get(app)?.values() ?? [])].reduce((sum, n) => sum + n, 0);
  const before = snapshots.get(app) ?? NONE;
  if (before.count === total) return;
  snapshots.set(app, total === 0 ? NONE : { count: total, hasUnsaved: true });
  for (const listener of listeners) listener();
}

/** Record how many unsaved items one source holds for an app; 0 clears it. */
export function setUnsavedInMemory(app: StorageApp, source: string, count: number): void {
  const bySource = sources.get(app) ?? new Map<string, number>();
  if (count > 0) bySource.set(source, count);
  else bySource.delete(source);
  sources.set(app, bySource);
  recompute(app);
}

/** Current unsaved state of an app, outside React. */
export function getUnsavedInMemory(app: StorageApp): UnsavedInMemory {
  return snapshots.get(app) ?? NONE;
}

export function subscribeUnsavedInMemory(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shared state hook: does this app hold changes only in this tab's memory? */
export function useUnsavedInMemory(app: StorageApp): UnsavedInMemory {
  return useSyncExternalStore(
    subscribeUnsavedInMemory,
    () => getUnsavedInMemory(app),
    () => NONE,
  );
}

/** For unit tests only. */
export function resetUnsavedInMemoryForTests(): void {
  sources.clear();
  snapshots.clear();
}

/**
 * Follow the outbox of an in-memory database: every row that waits for the server is a change
 * the tab alone holds. A live query sees writes from any call site, so no write path has to
 * report itself.
 */
export function trackMemoryOutbox(db: WgwOfflineDatabase): void {
  const source = `outbox:${db.accountKey}`;
  liveQuery(() => db.outbox.toArray()).subscribe({
    next: (rows) => {
      const perApp = new Map<StorageApp, number>();
      for (const row of rows) {
        const app = appForOfflineDomain(row.domain);
        if (app) perApp.set(app, (perApp.get(app) ?? 0) + 1);
      }
      for (const app of STORAGE_APPS) setUnsavedInMemory(app, source, perApp.get(app) ?? 0);
    },
    error: () => undefined,
  });
}
