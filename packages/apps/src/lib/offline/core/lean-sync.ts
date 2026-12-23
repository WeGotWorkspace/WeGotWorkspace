/**
 * What a sync pass may fetch and keep, from the device storage policy (#2642).
 *
 * One helper owns the decision, so an app never hard-codes it:
 * - `full`: every item, as before the policy existed.
 * - `lean`: a recent window, plus items the user opened or pinned. No attachments.
 * - `off`: nothing.
 *
 * An app supplies only the shape of its own window (recent days, recent item
 * count); {@link LEAN_BUDGETS} declares it. Drive and Docs keep their own
 * `autoBodySync` and `maxFileSizeBytes` gates inside `lean`: this helper only
 * narrows what those gates let through.
 */
import {
  appForOfflineDomain,
  readStoragePolicyState,
  storagePolicy,
  type StorageApp,
  type StorageMode,
  type StoragePolicyState,
} from "@/lib/offline/core/storage-policy";

/** The window `lean` keeps for one app. An app uses the field that fits its data. */
export type LeanBudget = {
  /** Items changed within this many days. */
  recentDays?: number;
  /** The newest this many items (per list, channel or pass). */
  recentCount?: number;
};

export const LEAN_BUDGETS: Record<StorageApp, LeanBudget> = {
  drive: { recentDays: 14 },
  docs: { recentDays: 30 },
  notes: { recentDays: 30 },
  tasks: { recentDays: 30 },
  contacts: { recentCount: 200 },
  calendar: { recentDays: 30 },
  chat: { recentCount: 200 },
  // Mail has its own per-mailbox windows (`mailWindows`); lean keeps the last 3 months.
  mail: { recentDays: 90 },
};

const DAY_MS = 24 * 60 * 60 * 1000;

export type SyncScope = {
  app: StorageApp;
  mode: StorageMode;
  /** Lean only: items changed at or after this time (ms) are in the window. */
  recentSinceMs: number | null;
  /** Lean only: the newest this many items are in the window. */
  recentCount: number | null;
  /** Attachments (photos, files hanging off an item) are fetched only in `full`. */
  attachments: boolean;
};

export type SyncScopeOptions = {
  state?: StoragePolicyState;
  budget?: LeanBudget;
  now?: number;
};

export function syncScope(app: StorageApp, options: SyncScopeOptions = {}): SyncScope {
  const { mode } = storagePolicy(app, options.state ?? readStoragePolicyState());
  const budget = options.budget ?? LEAN_BUDGETS[app];
  const now = options.now ?? Date.now();
  const lean = mode === "lean";
  return {
    app,
    mode,
    recentSinceMs:
      lean && budget.recentDays !== undefined ? now - budget.recentDays * DAY_MS : null,
    recentCount: lean && budget.recentCount !== undefined ? budget.recentCount : null,
    attachments: mode === "full",
  };
}

/** The scope of the app that governs a registered offline domain. */
export function syncScopeForDomain(domain: string, options?: SyncScopeOptions): SyncScope | null {
  const app = appForOfflineDomain(domain);
  return app ? syncScope(app, options) : null;
}

/** False in `off`: the pass has nothing to do. */
export function syncPassAllowed(scope: SyncScope): boolean {
  return scope.mode !== "off";
}

export type SyncItem = {
  id: string;
  /** When the item last changed (ms). Unknown is treated as inside the window. */
  timeMs?: number | null;
  /** Position among the app's items, newest first. */
  rank?: number;
};

/** One item against the scope. `kept` holds the ids the user opened or pinned. */
export function inSyncScope(
  scope: SyncScope,
  item: SyncItem,
  kept: ReadonlySet<string> = new Set(),
): boolean {
  if (scope.mode === "off") return false;
  if (scope.mode === "full") return true;
  if (kept.has(item.id)) return true;
  const { recentSinceMs, recentCount } = scope;
  if (recentSinceMs === null && recentCount === null) return false;
  const byTime = recentSinceMs !== null && (item.timeMs == null || item.timeMs >= recentSinceMs);
  const byCount = recentCount !== null && item.rank !== undefined && item.rank < recentCount;
  return byTime || byCount;
}

/**
 * The items a pass may fetch. Items keep their order. Rank for a count window
 * follows the time, newest first, or the given order when no time is known.
 */
export function selectForSync<T>(
  scope: SyncScope,
  items: readonly T[],
  describe: (item: T) => { id: string; timeMs?: number | null },
  kept: ReadonlySet<string> = new Set(),
): T[] {
  if (scope.mode === "full") return [...items];
  if (scope.mode === "off") return [];
  const described = items.map((item, index) => ({ item, index, ...describe(item) }));
  const newestFirst = [...described].sort(
    (a, b) => (b.timeMs ?? 0) - (a.timeMs ?? 0) || a.index - b.index,
  );
  const useTime = described.some((entry) => entry.timeMs != null);
  const rankOf = new Map<number, number>();
  (useTime ? newestFirst : described).forEach((entry, rank) => rankOf.set(entry.index, rank));
  return described
    .filter((entry) =>
      inSyncScope(
        scope,
        { id: entry.id, timeMs: entry.timeMs, rank: rankOf.get(entry.index) },
        kept,
      ),
    )
    .map((entry) => entry.item);
}
