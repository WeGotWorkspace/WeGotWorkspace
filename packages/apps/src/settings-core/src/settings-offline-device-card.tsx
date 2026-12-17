import { useState } from "react";
import { Button } from "@/button/src/button";
import { Tag } from "@/tag/src/tag";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { useDeviceProfileQuestion } from "@/lib/offline/core/device-profile-question";
import {
  mbToOfflineFileSizeBytes,
  maxOfflineFileSizeMb,
  writeOfflineDeviceContentSettings,
} from "@/lib/offline/core/offline-device-settings";
import { computeSharedSignOutPlan } from "@/lib/offline/core/shared-sign-out-plan";
import { changeStorageMode } from "@/lib/offline/core/storage-mode-change";
import {
  DEFAULT_BODY_SYNC_BUDGET,
  readStoragePolicyState,
  STORAGE_APPS,
  storagePolicy,
  writeStoragePolicyState,
  type DeviceProfile,
  type StorageMode,
} from "@/lib/offline/core/storage-policy";
import { useStoragePolicyState } from "@/lib/offline/core/use-storage-policy-state";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { offlineDeviceLabels as labels } from "@/settings-core/src/settings-offline-device-labels";
import { useSettingsAutosave } from "@/settings-core/src/use-settings-autosave";

/** Steps for the size limit; a value saved before (a free number) is kept as its own option. */
const MAX_FILE_SIZE_STEPS_MB = [1, 2, 4, 8, 16, 32, 64, 100];

function maxFileSizeOptions(current: number): number[] {
  if (MAX_FILE_SIZE_STEPS_MB.includes(current)) return MAX_FILE_SIZE_STEPS_MB;
  return [...MAX_FILE_SIZE_STEPS_MB, current].sort((a, b) => a - b);
}

/**
 * The "This device" card of the Offline pane: whose device this is, and, on an own device, the
 * largest Drive file saved automatically. An own device keeps everything and a shared device
 * keeps nothing; the per-app modes of the engine are not offered here.
 */
export function SettingsOfflineDeviceCard() {
  const state = useStoragePolicyState();
  const profile = state.profile;
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  const { showError, showSuccess } = useAppToast();
  const trackSave = useSettingsAutosave();
  const question = useDeviceProfileQuestion();
  const budget = storagePolicy("drive", state).budget ?? DEFAULT_BODY_SYNC_BUDGET;
  const maxFileSizeMb = maxOfflineFileSizeMb({
    contentSyncEnabled: budget.autoBodySync,
    maxFileSizeBytes: budget.maxFileSizeBytes,
  });

  const [raising, setRaising] = useState(false);
  const stuckApps =
    profile === "own" ? STORAGE_APPS.filter((app) => storagePolicy(app, state).mode === "off") : [];

  const reportError = (error: unknown) =>
    showError(error instanceof Error ? error.message : String(error));

  const changeMaxFileSize = (value: string) => {
    const mb = Number.parseInt(value, 10);
    if (Number.isNaN(mb) || (budget.autoBodySync && mb === maxFileSizeMb)) return;
    void trackSave(() =>
      // Picking a size is a decision to save files up to it, also after an older "off".
      writeOfflineDeviceContentSettings({
        contentSyncEnabled: true,
        maxFileSizeBytes: mbToOfflineFileSizeBytes(mb),
      }),
    ).catch(reportError);
  };

  const retryRaise = () => {
    void trackSave(async () => {
      setRaising(true);
      try {
        for (const app of stuckApps) {
          const result = await changeStorageMode(app, "full");
          if (!result.ok) throw new Error(labels.raiseFailed);
        }
      } finally {
        setRaising(false);
      }
    }).catch(reportError);
  };

  /** Copy memory-only edits to the device and turn every app on; the profile becomes own. */
  const makeOwn = async () => {
    // Own turns every app on `off` into `full`. Rooms are only copied once the profile is
    // own, so write it first with those apps still explicitly `off` (setDeviceProfile would
    // clear the modes and move every tab to the durable backend before the copy).
    // On a shared device an app can still hold its collab body only in memory, so every app
    // goes through the copy there, back to the mode it had.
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
    setRaising(true);
    try {
      let copied = false;
      for (const { app, target } of toRaise) {
        const result = await changeStorageMode(app, target);
        if (!result.ok) {
          // Nothing copied yet: go back to the earlier state so choosing My own device retries.
          // After a copy the profile stays own (a shared profile would pin copied rooms to memory).
          if (!copied) writeStoragePolicyState(() => before);
          throw new Error(labels.raiseFailed);
        }
        copied = true;
      }
      // An own device keeps everything: automatic file saving is on again, at its size.
      writeOfflineDeviceContentSettings({ contentSyncEnabled: true });
    } finally {
      setRaising(false);
    }
  };

  /** Every switch between own and shared asks first; Cancel changes nothing. */
  const changeProfile = (next: DeviceProfile) => {
    if (next === profile) return;
    if (profile === null && next === "own") {
      // The first answer on a device that was never asked: nothing to lose or to download yet.
      void trackSave(makeOwn).catch(reportError);
      return;
    }
    if (next === "own") {
      requestConfirm({
        title: labels.ownTitle,
        description: labels.ownDescription,
        confirmLabel: labels.ownConfirm,
        cancelLabel: labels.cancel,
        onConfirm: () =>
          void trackSave(makeOwn)
            .then(() => showSuccess(labels.ownDone))
            .catch(reportError),
      });
      return;
    }
    void computeSharedSignOutPlan({})
      .then((plan) =>
        requestConfirm({
          title: labels.sharedTitle,
          description: labels.sharedDescription(plan.unsent, plan.queuedUploads),
          confirmLabel: labels.sharedConfirm,
          cancelLabel: labels.cancel,
          variant: "destructive",
          onConfirm: () =>
            void trackSave(() => question.answer("shared", { confirmed: true }))
              .then(() => showSuccess(labels.sharedDone))
              .catch(reportError),
        }),
      )
      .catch(() => showError(labels.countFailed));
  };

  return (
    <>
      <SettingsPaneCard title={labels.deviceTitle}>
        <FieldLabelRow
          layout="inline"
          label={labels.profileLabel}
          description={labels.profileDescription}
          labelAccessory={
            profile === null ? <Tag label={labels.profileNotSet} tone="pending" /> : null
          }
        >
          <Select
            value={profile ?? ""}
            onValueChange={(value) => changeProfile(value as DeviceProfile)}
          >
            <CollectionGhostSelectTrigger
              aria-label={labels.profileLabel}
              label={<SelectValue placeholder={labels.profilePlaceholder} />}
            />
            <SelectContent align="end">
              <SelectItem value="own">{labels.profileOwn}</SelectItem>
              <SelectItem value="shared">{labels.profileShared}</SelectItem>
            </SelectContent>
          </Select>
        </FieldLabelRow>
        {stuckApps.length > 0 && !raising ? (
          <Button type="button" variant="outline" onClick={retryRaise}>
            {labels.tryAgain}
          </Button>
        ) : null}
        {profile === "shared" ? (
          <p className="text-sm text-muted-foreground">{labels.sharedExplainer}</p>
        ) : (
          <FieldLabelRow
            layout="inline"
            label={labels.maxFileSizeLabel}
            description={labels.maxFileSizeDescription}
          >
            <Select
              value={budget.autoBodySync ? String(maxFileSizeMb) : ""}
              onValueChange={changeMaxFileSize}
            >
              <CollectionGhostSelectTrigger
                aria-label={labels.maxFileSizeLabel}
                label={<SelectValue placeholder={labels.maxFileSizeOff} />}
              />
              <SelectContent align="end">
                {maxFileSizeOptions(maxFileSizeMb).map((mb) => (
                  <SelectItem key={mb} value={String(mb)}>
                    {mb} MB
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldLabelRow>
        )}
      </SettingsPaneCard>
      {confirmDialog}
    </>
  );
}
