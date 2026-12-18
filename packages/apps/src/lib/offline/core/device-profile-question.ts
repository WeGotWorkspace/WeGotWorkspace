import { useCallback, useState, useSyncExternalStore } from "react";
import {
  wipeOfflineDomain,
  WIPEABLE_OFFLINE_DOMAINS,
} from "@/lib/offline/core/offline-wipe-domain";
import {
  computeSharedSignOutPlan,
  type SharedSignOutPlan,
} from "@/lib/offline/core/shared-sign-out-plan";
import { writeOfflineDeviceContentSettings } from "@/lib/offline/core/offline-device-settings";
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
 * Save the answer. `own` only records it. `shared` moves every app to `off` (it clears per-app
 * overrides, as the profile sets the defaults), so what the device already holds is wiped first:
 * every domain on disk and what this tab holds in memory. The profile is saved only after every
 * wipe succeeded, so a wipe that throws leaves the question unanswered and the error with the
 * caller. Unsent changes and queued uploads are never discarded unless the caller passes
 * `confirmed` after showing their count.
 */
export async function answerDeviceProfile(
  profile: DeviceProfile,
  options: { confirmed?: boolean } = {},
  deps: DeviceProfileAnswerDeps = {},
): Promise<AnswerResult> {
  if (profile === "own") {
    setDeviceProfile("own");
    // An own device keeps everything: a device migrated with automatic file saving off follows.
    writeOfflineDeviceContentSettings({ contentSyncEnabled: true });
    return { status: "saved" };
  }
  const plan = await (deps.computePlan ?? (() => computeSharedSignOutPlan({})))();
  if (plan.needsDialog && !options.confirmed) return { status: "needs-confirm", plan };
  const wipe = deps.wipeDomain ?? wipeOfflineDomain;
  for (const domain of deps.domains ?? WIPEABLE_OFFLINE_DOMAINS) {
    await wipe(domain, { discardQueuedUploads: options.confirmed === true });
  }
  await (deps.wipeMemory ?? defaultWipeMemory)();
  setDeviceProfile("shared");
  return { status: "saved" };
}

async function defaultWipeMemory(): Promise<void> {
  const { wipeAllMemory } = await import("@/lib/offline/core/memory-offline-data");
  await wipeAllMemory();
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
    const result = await answerDeviceProfile(next, options);
    setPendingConfirm(result.status === "needs-confirm" ? result.plan : null);
    return result;
  }, []);
  return {
    shouldAsk: profile === null,
    profile,
    pendingConfirm,
    answer,
    cancelConfirm: () => setPendingConfirm(null),
  };
}
