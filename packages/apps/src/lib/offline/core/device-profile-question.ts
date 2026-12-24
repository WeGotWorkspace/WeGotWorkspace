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
import { changeStorageMode } from "@/lib/offline/core/storage-mode-change";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import {
  markDeviceAnswerPending,
  readStoragePolicyState,
  setDeviceProfile,
  STORAGE_APPS,
  storagePolicy,
  subscribeStoragePolicy,
  writeStoragePolicyState,
  type DeviceProfile,
  type StorageMode,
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

export const RAISE_FAILED =
  "Your apps could not be moved to this device. The change was not completed.";

/**
 * Copy memory-only edits to the device and turn every app on; the profile becomes own. Own turns
 * every app on `off` into `full`. Rooms are only copied once the profile is own, so write it first
 * with those apps still explicitly `off` (setDeviceProfile would clear the modes and move every
 * tab to the durable backend before the copy). On a shared device an app can still hold its
 * collab body only in memory, so every app goes through the copy there, back to the mode it had.
 * A failed copy that copied nothing restores the earlier state, the pending question included.
 */
export async function makeDeviceOwn(
  changeMode: typeof changeStorageMode = changeStorageMode,
): Promise<void> {
  const before = readStoragePolicyState();
  const toRaise = STORAGE_APPS.flatMap((app) => {
    const mode = storagePolicy(app, before).mode;
    if (mode === "off") return [{ app, target: "full" as StorageMode }];
    return before.profile === "shared" ? [{ app, target: mode }] : [];
  });
  writeStoragePolicyState((current) => ({
    ...current,
    profile: "own",
    modes: {
      ...(before.profile === "shared" ? {} : current.modes),
      ...Object.fromEntries(toRaise.map(({ app }) => [app, "off" as const])),
    },
  }));
  let copied = false;
  for (const { app, target } of toRaise) {
    const result = await changeMode(app, target);
    if (!result.ok) {
      // Nothing copied yet: go back to the earlier state so choosing My own device retries.
      // After a copy the profile stays own (a shared profile would pin copied rooms to memory).
      if (!copied) {
        writeStoragePolicyState(() => before);
        // The write above cleared the pending key with the profile; the device keeps nothing
        // while the question is open, so the edits in memory stay what the apps read.
        if (before.pendingAnswer) markDeviceAnswerPending();
      }
      throw new Error(RAISE_FAILED);
    }
    copied = true;
  }
  // An own device keeps everything: automatic file saving is on again, at its size.
  writeOfflineDeviceContentSettings({ contentSyncEnabled: true });
}

export type DeviceProfileAnswerDeps = {
  changeMode?: typeof changeStorageMode;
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
    // Edits typed while the question was open exist only in memory: copy them, then turn on.
    await makeDeviceOwn(deps.changeMode);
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
  // A tab left open after a sign-out must not ask: an answer would bring the removed choice back.
  const loggedOut = useSyncExternalStore(subscribeStoragePolicy, readLoggedOutMarker, () => false);
  const [pendingConfirm, setPendingConfirm] = useState<SharedSignOutPlan | null>(null);
  const answer = useCallback(async (next: DeviceProfile, options: { confirmed?: boolean } = {}) => {
    const result = await answerDeviceProfile(next, options);
    setPendingConfirm(result.status === "needs-confirm" ? result.plan : null);
    return result;
  }, []);
  return {
    shouldAsk: profile === null && !loggedOut,
    profile,
    pendingConfirm,
    answer,
    cancelConfirm: () => setPendingConfirm(null),
  };
}
