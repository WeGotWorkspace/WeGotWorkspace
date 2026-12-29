import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType } from "react";
import { HardDrive } from "lucide-react";
import { Button } from "@/button/src/button";
import { FieldLabelRow } from "@/ui/field-label-row";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { useAppToast } from "@/hooks/use-app-toast";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import { resolveOfflineUsername } from "@/lib/offline/core/offline-account";
import { clearAutoOfflineCopies } from "@/lib/offline/drive/drive-offline-cache-clear";
import { DRIVE_DOMAIN } from "@/lib/offline/drive/drive-schema";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";

const CLEAR_CACHE_EXPLAINER =
  "Removes the file contents saved automatically on this device. Files you made available offline yourself, and changes not sent yet, stay.";

/** Bytes this app keeps on the device, or null when the browser cannot say (no secure context). */
async function estimateDeviceUsageBytes(): Promise<number | null> {
  if (typeof navigator === "undefined" || typeof navigator.storage?.estimate !== "function") {
    return null;
  }
  try {
    const { usage } = await navigator.storage.estimate();
    return typeof usage === "number" && Number.isFinite(usage) ? usage : null;
  } catch {
    return null;
  }
}

// The card pulls in the storage-mode code (yjs, y-indexeddb); keep it out of the entry chunk.
// A chunk that fails to load leaves the card out instead of replacing the page.
const SettingsOfflineDeviceCard = lazy(() =>
  import("@/settings-core/src/settings-offline-device-card")
    .then((module) => ({
      default: module.SettingsOfflineDeviceCard as ComponentType,
    }))
    .catch(() => ({
      default: (() => null) as ComponentType,
    })),
);

// What this device keeps of each mailbox; its storage code stays out of the entry chunk too.
const SettingsMailDeviceCard = lazy(() =>
  import("@/settings-core/src/settings-mail-device-card")
    .then((module) => ({ default: module.SettingsMailDeviceCard as ComponentType }))
    .catch(() => ({ default: (() => null) as ComponentType })),
);

export function SettingsOfflinePane() {
  const [usageBytes, setUsageBytes] = useState<number | null>(null);
  /** The account whose offline cache is on this device; null when there is none (or after logout). */
  const [username, setUsername] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  const { show, showError } = useAppToast();

  const refreshUsage = useCallback(async () => {
    setUsageBytes(await estimateDeviceUsageBytes());
  }, []);

  useEffect(() => {
    let cancelled = false;
    void import("@/lib/offline/core/offline-wipe-domain").then(({ WIPEABLE_OFFLINE_DOMAINS }) => {
      if (cancelled) return;
      setUsername(
        [DRIVE_DOMAIN, ...WIPEABLE_OFFLINE_DOMAINS]
          .map((domain) => resolveOfflineUsername(domain, undefined))
          .find((name) => name !== null) ?? null,
      );
    });
    void estimateDeviceUsageBytes().then((bytes) => {
      if (!cancelled) setUsageBytes(bytes);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const clearCache = async () => {
    if (!username) return;
    setClearing(true);
    try {
      const { removedPaths } = await clearAutoOfflineCopies(username);
      show(
        removedPaths.length === 0
          ? "No saved files to clear"
          : removedPaths.length === 1
            ? "Cleared 1 offline file"
            : `Cleared ${removedPaths.length} offline files`,
      );
      await refreshUsage();
    } catch (error) {
      showError(error instanceof Error ? error.message : String(error));
    } finally {
      setClearing(false);
    }
  };

  const requestClearCache = () =>
    requestConfirm({
      title: "Clear cache?",
      description: CLEAR_CACHE_EXPLAINER,
      confirmLabel: "Clear cache",
      cancelLabel: "Cancel",
      variant: "destructive",
      onConfirm: () => void clearCache(),
    });

  return (
    <>
      <Suspense fallback={null}>
        <SettingsOfflineDeviceCard />
        <SettingsMailDeviceCard />
      </Suspense>
      {username ? (
        <SettingsPaneCard title="Storage" icon={<HardDrive aria-hidden />}>
          <FieldLabelRow
            layout="inline"
            label="Offline storage"
            description={
              usageBytes === null
                ? "Files saved on this device for offline use."
                : `${formatBytesCompact(usageBytes)} in use on this device`
            }
          >
            <Button
              variant="outline"
              severity="danger"
              size="sm"
              disabled={clearing}
              onClick={requestClearCache}
            >
              Clear cache
            </Button>
          </FieldLabelRow>
        </SettingsPaneCard>
      ) : null}
      {confirmDialog}
    </>
  );
}
