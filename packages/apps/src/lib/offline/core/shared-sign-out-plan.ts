import { useEffect, useState } from "react";
import { countDomainWipe, WIPEABLE_OFFLINE_DOMAINS } from "@/lib/offline/core/offline-wipe-domain";
import { readStoragePolicyState, STORAGE_APPS } from "@/lib/offline/core/storage-policy";
import { getUnsavedInMemory } from "@/lib/offline/core/unsaved-in-memory";

/**
 * What a shared-profile sign-out discards (#2642), counted before anything is deleted. The sign-out
 * screen shows one dialog with these numbers when `needsDialog` is true, and wipes without a
 * prompt otherwise. This module is only the data; chunk F renders it.
 */
export type SharedSignOutPlan = {
  /** Outbox rows that wait for the server, summed over every domain. */
  outboxRows: number;
  /** Collab rooms whose last edit the server has not seen. */
  pendingCollabBodies: number;
  /** Changes an app in mode `off` holds only in this tab's memory. */
  inMemory: number;
  /** Files in the Drive upload queue. */
  queuedUploads: number;
  /** `outboxRows + pendingCollabBodies + inMemory`: unsent changes the wipe would lose. */
  unsent: number;
  /** True when something would be lost, or when it could not be counted. */
  needsDialog: boolean;
};

export type SharedSignOutPlanDeps = {
  countDomain?: typeof countDomainWipe;
  domains?: readonly string[];
  inMemoryCount?: () => number;
};

function memoryUnsentTotal(): number {
  return STORAGE_APPS.reduce((sum, app) => sum + getUnsavedInMemory(app).count, 0);
}

/** Count what a sign-out would discard. A failed count throws: the caller must ask, not wipe. */
export async function computeSharedSignOutPlan(
  deps: SharedSignOutPlanDeps = {},
): Promise<SharedSignOutPlan> {
  const countDomain = deps.countDomain ?? countDomainWipe;
  const domains = deps.domains ?? WIPEABLE_OFFLINE_DOMAINS;
  let outboxRows = 0;
  let pendingCollabBodies = 0;
  let queuedUploads = 0;
  for (const domain of domains) {
    const counts = await countDomain(domain);
    outboxRows += counts.outboxRows;
    pendingCollabBodies += counts.pendingCollabBodies;
    queuedUploads += counts.queuedUploads;
  }
  const inMemory = (deps.inMemoryCount ?? memoryUnsentTotal)();
  const unsent = outboxRows + pendingCollabBodies + inMemory;
  return {
    outboxRows,
    pendingCollabBodies,
    inMemory,
    queuedUploads,
    unsent,
    needsDialog: unsent > 0 || queuedUploads > 0,
  };
}

export type SharedSignOutPlanState =
  | { status: "loading"; shared: boolean; plan: null }
  /** Own profile (or unanswered): the existing sign-out flow applies. */
  | { status: "not-shared"; shared: false; plan: null }
  | { status: "ready"; shared: true; plan: SharedSignOutPlan }
  /** The count failed: show the dialog without numbers rather than wipe unseen. */
  | { status: "error"; shared: true; plan: null };

/**
 * Plan for the sign-out screen. Only a device whose profile is `shared` plans; for `own` and for
 * a device that has not answered yet, sign-out keeps today's prompt.
 */
export function useSharedSignOutPlan(
  deps: SharedSignOutPlanDeps & { profile?: "own" | "shared" | null } = {},
): SharedSignOutPlanState {
  const profile = deps.profile !== undefined ? deps.profile : readStoragePolicyState().profile;
  const shared = profile === "shared";
  const [state, setState] = useState<SharedSignOutPlanState>(
    shared
      ? { status: "loading", shared: true, plan: null }
      : { status: "not-shared", shared: false, plan: null },
  );
  const { countDomain, domains, inMemoryCount } = deps;
  useEffect(() => {
    if (!shared) {
      setState({ status: "not-shared", shared: false, plan: null });
      return;
    }
    let cancelled = false;
    computeSharedSignOutPlan({ countDomain, domains, inMemoryCount }).then(
      (plan) => {
        if (!cancelled) setState({ status: "ready", shared: true, plan });
      },
      () => {
        if (!cancelled) setState({ status: "error", shared: true, plan: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shared, countDomain, domains, inMemoryCount]);
  return state;
}
