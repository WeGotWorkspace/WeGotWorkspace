import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  countDiscardedQueuedUploads,
  countDiscardedUnsyncedChanges,
} from "@/lib/offline/core/offline-wipe";
import {
  readStoragePolicyState,
  STORAGE_APPS,
  subscribeStoragePolicy,
} from "@/lib/offline/core/storage-policy";
import { getUnsavedInMemory } from "@/lib/offline/core/unsaved-in-memory";

/**
 * What a shared-profile sign-out discards (#2642), counted before anything is deleted. The numbers
 * are the device-wide counts the logout wipe itself matches (every account database, every listed
 * collab room, and what apps in mode `off` hold in this tab's memory): a count built from the
 * cached rows alone would miss a room no row names. The sign-out screen shows one dialog with
 * these numbers when `needsDialog` is true. This module is only the data; the screen renders it.
 */
export type SharedSignOutPlan = {
  /** Unsent changes the wipe discards: outbox rows, collab bodies not yet sent, and `inMemory`. */
  unsent: number;
  /** Of `unsent`, what apps in mode `off` hold only in this tab's memory. */
  inMemory: number;
  /** Files in the Drive upload queue. */
  queuedUploads: number;
  /** True when something would be lost. A failed count throws instead: the caller must ask. */
  needsDialog: boolean;
};

export type SharedSignOutPlanDeps = {
  countUnsynced?: () => Promise<number>;
  countUploads?: () => Promise<number>;
  inMemoryCount?: () => number;
};

function memoryUnsentTotal(): number {
  return STORAGE_APPS.reduce((sum, app) => sum + getUnsavedInMemory(app).count, 0);
}

/** Count what a sign-out would discard. A failed count throws: the caller must ask, not wipe. */
export async function computeSharedSignOutPlan(
  deps: SharedSignOutPlanDeps = {},
): Promise<SharedSignOutPlan> {
  const unsent = await (deps.countUnsynced ?? countDiscardedUnsyncedChanges)();
  const queuedUploads = await (deps.countUploads ?? countDiscardedQueuedUploads)();
  const inMemory = (deps.inMemoryCount ?? memoryUnsentTotal)();
  return { unsent, inMemory, queuedUploads, needsDialog: unsent > 0 || queuedUploads > 0 };
}

export type SharedSignOutPlanState =
  | { status: "loading"; shared: true; plan: null }
  /** Own profile (or unanswered): the existing sign-out flow applies. */
  | { status: "not-shared"; shared: false; plan: null }
  | { status: "ready"; shared: true; plan: SharedSignOutPlan }
  /** The count failed: show the dialog without numbers rather than wipe unseen. */
  | { status: "error"; shared: true; plan: null };

const readProfile = () => readStoragePolicyState().profile;

/**
 * Plan for the sign-out screen. Only a device whose profile is `shared` plans; for `own` and for
 * a device that has not answered yet, sign-out keeps today's prompt. Follows the profile while
 * mounted. `deps` may be inline functions: they are read when the count starts.
 */
export function useSharedSignOutPlan(deps: SharedSignOutPlanDeps = {}): SharedSignOutPlanState {
  const profile = useSyncExternalStore(subscribeStoragePolicy, readProfile, () => null);
  const shared = profile === "shared";
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [counted, setCounted] = useState<SharedSignOutPlanState | null>(null);
  useEffect(() => {
    if (!shared) {
      setCounted(null);
      return;
    }
    let cancelled = false;
    setCounted(null);
    computeSharedSignOutPlan(depsRef.current).then(
      (plan) => {
        if (!cancelled) setCounted({ status: "ready", shared: true, plan });
      },
      () => {
        if (!cancelled) setCounted({ status: "error", shared: true, plan: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shared]);
  if (!shared) return { status: "not-shared", shared: false, plan: null };
  return counted ?? { status: "loading", shared: true, plan: null };
}
