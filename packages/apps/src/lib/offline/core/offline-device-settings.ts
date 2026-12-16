import {
  DEFAULT_BODY_SYNC_BUDGET,
  readStoragePolicyState,
  setBodySyncBudget,
  storagePolicy,
  subscribeStoragePolicy,
} from "@/lib/offline/core/storage-policy";

export type OfflineDeviceContentSettings = {
  contentSyncEnabled: boolean;
  maxFileSizeBytes: number;
};

export const DEFAULT_OFFLINE_DEVICE_CONTENT_SETTINGS: OfflineDeviceContentSettings = {
  contentSyncEnabled: DEFAULT_BODY_SYNC_BUDGET.autoBodySync,
  maxFileSizeBytes: DEFAULT_BODY_SYNC_BUDGET.maxFileSizeBytes,
};

type SettingsListener = (settings: OfflineDeviceContentSettings) => void;
type BodySyncApp = "drive" | "docs";

/** Body-sync settings for an app, from the device storage policy (#2642). */
export function readOfflineDeviceContentSettings(
  app: BodySyncApp = "drive",
): OfflineDeviceContentSettings {
  const policy = storagePolicy(app, readStoragePolicyState());
  const budget = policy.budget ?? DEFAULT_BODY_SYNC_BUDGET;
  return {
    // A mode of `off` keeps no bodies, whatever the budget says.
    contentSyncEnabled: policy.mode !== "off" && budget.autoBodySync,
    maxFileSizeBytes: budget.maxFileSizeBytes,
  };
}

/** Persist body-sync settings. Drive and Docs share one choice in the settings pane. */
export function writeOfflineDeviceContentSettings(
  next: Partial<OfflineDeviceContentSettings>,
): OfflineDeviceContentSettings {
  const budget = {
    ...(next.contentSyncEnabled !== undefined ? { autoBodySync: next.contentSyncEnabled } : {}),
    ...(next.maxFileSizeBytes !== undefined ? { maxFileSizeBytes: next.maxFileSizeBytes } : {}),
  };
  setBodySyncBudget("drive", budget);
  setBodySyncBudget("docs", budget);
  return readOfflineDeviceContentSettings();
}

/** Subscribe to settings changes (same-tab writes and cross-tab storage events). */
export function subscribeOfflineDeviceContentSettings(listener: SettingsListener): () => void {
  return subscribeStoragePolicy(() => listener(readOfflineDeviceContentSettings()));
}

export function isEligibleForAutoContentSync(
  sizeBytes: number | null | undefined,
  settings: OfflineDeviceContentSettings = readOfflineDeviceContentSettings(),
): boolean {
  if (!settings.contentSyncEnabled) return false;
  if (typeof sizeBytes !== "number" || sizeBytes < 0) return true;
  return sizeBytes <= settings.maxFileSizeBytes;
}

export function maxOfflineFileSizeMb(settings = readOfflineDeviceContentSettings()): number {
  return Math.round((settings.maxFileSizeBytes / (1024 * 1024)) * 10) / 10;
}

export function mbToOfflineFileSizeBytes(mb: number): number {
  return Math.max(1, Math.floor(mb)) * 1024 * 1024;
}
