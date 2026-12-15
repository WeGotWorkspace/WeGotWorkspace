import { useCallback, useState, useSyncExternalStore } from "react";
import { wipeAllMemory } from "@/lib/offline/core/memory-offline-data";
import {
  wipeOfflineDomain,
  WIPEABLE_OFFLINE_DOMAINS,
} from "@/lib/offline/core/offline-wipe-domain";
import {
  computeSharedSignOutPlan,
  type SharedSignOutPlan,
} from "@/lib/offline/core/shared-sign-out-plan";
import {
  readStoragePolicyState,
  setDeviceProfile,
  subscribeStoragePolicy,
  type DeviceProfile,
} from "@/lib/offline/core/storage-policy";

/**
 * The first-sign-in question: is this device yours, or shared (#2642). A device that has never
 * answered reads `profile === null` and behaves as before until it does; this module only holds
 * the state and the answer. Chunk F renders the question.
 */

export type AnswerResult =
  /** The profile is saved. */
  | { status: "saved" }
  /** Answering `shared` would discard this; show the numbers and call again with `confirmed`. */
  | { status: "needs-confirm"; plan: SharedSignOutPlan };

export type DeviceProfileAnswerDeps = {
  computePlan?: () => Promise<SharedSignOutPlan>;
  wipeDomain?: typeof wipeOfflineDomain;
  wipeMemory?: () => Promise<void>;
  domains?: readonly string[];
};

/**
 * Save the answer. `own` records it and clears per-app overrides, so the profile default applies.
 * `shared` moves every app to `off`: what the device already holds on disk and in this tab's
 * memory is wiped first, and the profile is saved only after that succeeded; unsent changes and queued
 * uploads are never discarded unless the caller passes `confirmed` after showing their count.
 */
export async function answerDeviceProfile(
  profile: DeviceProfile,
  options: { confirmed?: boolean } = {},
  deps: DeviceProfileAnswerDeps = {},
): Promise<AnswerResult> {
  if (profile === "own") {
    setDeviceProfile("own");
    return { status: "saved" };
  }
  const plan = await (deps.computePlan ?? (() => computeSharedSignOutPlan({})))();
  if (plan.needsDialog && !options.confirmed) return { status: "needs-confirm", plan };
  // Wipe first, save the profile after: a wipe that throws leaves the profile unanswered, so the
  // question comes back and the domains that were not wiped are not left on disk as `shared`.
  const wipe = deps.wipeDomain ?? wipeOfflineDomain;
  for (const domain of deps.domains ?? WIPEABLE_OFFLINE_DOMAINS) {
    await wipe(domain, { discardQueuedUploads: options.confirmed === true });
  }
  // What the plan counted in memory goes too, or a later mode raise would copy it to disk.
  await (deps.wipeMemory ?? wipeAllMemory)();
  setDeviceProfile("shared");
  return { status: "saved" };
}

export type DeviceProfileQuestion = {
  /** True until the device has answered. */
  shouldAsk: boolean;
  profile: DeviceProfile | null;
  /** Set while `answer` waits for a confirm of what a `shared` answer would discard. */
  pendingConfirm: SharedSignOutPlan | null;
  answer: (profile: DeviceProfile, options?: { confirmed?: boolean }) => Promise<AnswerResult>;
  cancelConfirm: () => void;
};

const readProfile = () => readStoragePolicyState().profile;

export function useDeviceProfileQuestion(): DeviceProfileQuestion {
  const profile = useSyncExternalStore(subscribeStoragePolicy, readProfile, () => null);
  const [pendingConfirm, setPendingConfirm] = useState<SharedSignOutPlan | null>(null);
  const answer = useCallback(async (next: DeviceProfile, options: { confirmed?: boolean } = {}) => {
    try {
      const result = await answerDeviceProfile(next, options);
      setPendingConfirm(result.status === "needs-confirm" ? result.plan : null);
      return result;
    } catch (error) {
      setPendingConfirm(null);
      throw error;
    }
  }, []);
  return {
    shouldAsk: profile === null,
    profile,
    pendingConfirm,
    answer,
    cancelConfirm: () => setPendingConfirm(null),
  };
}
