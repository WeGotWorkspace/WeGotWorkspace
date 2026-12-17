import { writeOfflineDeviceContentSettings } from "@/lib/offline/core/offline-device-settings";
import { changeStorageMode } from "@/lib/offline/core/storage-mode-change";
import {
  markDeviceAnswerPending,
  readStoragePolicyState,
  STORAGE_APPS,
  storagePolicy,
  writeStoragePolicyState,
  type StorageMode,
} from "@/lib/offline/core/storage-policy";

export const MOVE_TO_DEVICE_FAILED =
  "Your apps could not be moved to this device. The change was not completed.";

/**
 * This device becomes the person's own: edits held only in memory are copied to the device, every
 * app turns on, and automatic file saving is on again. Used by the Settings card and by the
 * sign-in question, which must not drop what a tab holds in memory while it is open.
 *
 * Rooms are copied only once the profile is own, so it is written first with those apps still
 * explicitly `off`: `setDeviceProfile` would clear the modes and move every tab to the durable
 * backend before the copy. On a shared device an app can still hold its collab body only in
 * memory, so every app goes through the copy there, back to the mode it had. A first copy that
 * fails puts the earlier state back, the open question included, so choosing again retries.
 */
export async function makeDeviceOwn(): Promise<void> {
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
    const result = await changeStorageMode(app, target);
    if (!result.ok) {
      // After a copy the profile stays own (a shared profile would pin copied rooms to memory).
      if (!copied) {
        writeStoragePolicyState(() => before);
        if (before.pendingAnswer) markDeviceAnswerPending();
      }
      throw new Error(MOVE_TO_DEVICE_FAILED);
    }
    copied = true;
  }
  writeOfflineDeviceContentSettings({ contentSyncEnabled: true });
}
