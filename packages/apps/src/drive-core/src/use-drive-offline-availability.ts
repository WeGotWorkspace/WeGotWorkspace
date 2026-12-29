import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnectivity } from "@/hooks/use-connectivity";
import {
  readOfflineDeviceContentSettings,
  subscribeOfflineDeviceContentSettings,
  type OfflineDeviceContentSettings,
} from "@/lib/offline/core/offline-device-settings";
import { listOutboxMutationsForDomain } from "@/lib/offline/core/outbox-store";
import { driveOutboxApiPath } from "@/lib/offline/drive/drive-outbox-flush";
import { DRIVE_DOMAIN } from "@/lib/offline/drive/drive-schema";
import {
  isDriveContentQueued,
  readDriveContentFailures,
  subscribeDriveContentRunState,
} from "@/lib/offline/drive/drive-content-run-state";
import { hasOfflineFileContent } from "@/lib/offline/shared/content-availability";
import type { DriveFile } from "@/lib/files/drive-models";
import { parseFileSizeBytes } from "@/lib/files/file-name-utils";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";
import { normalizeDriveAvailabilityPath } from "@/lib/offline/drive/drive-availability-store";

function fileApiPath(file: DriveFile): string | null {
  const path = file.apiPath?.trim();
  return path ? normalizeDriveAvailabilityPath(path) : null;
}

/** Row refreshes while the copy runs: at most one per this many ms. */
const RUN_STATE_REFRESH_MS = 750;

export type DriveRowOfflineState = "available" | "syncing" | "failed" | "too-large" | "none";

/**
 * Offline state of one row (#2063 measurement 2):
 * - a row spins only while the current run will still download that file,
 *   and never while the device is offline;
 * - a file whose automatic download failed shows as failed, also while a
 *   later run retries it, until a copy is stored.
 * Folders, files above the limit and files already stored keep their own state.
 */
export function driveRowOfflineState(input: {
  hasLocal: boolean;
  isFolder: boolean;
  sizeBytes: number | null;
  queued: boolean;
  failed: boolean;
  online: boolean;
  settings: OfflineDeviceContentSettings;
}): DriveRowOfflineState {
  if (input.hasLocal) return "available";
  if (input.isFolder) return "none";
  const { settings, sizeBytes } = input;
  if (input.failed) return "failed";
  if (input.queued && input.online) return "syncing";
  if (
    input.online &&
    settings.contentSyncEnabled &&
    sizeBytes != null &&
    sizeBytes > settings.maxFileSizeBytes
  ) {
    return "too-large";
  }
  return "none";
}

/** A failure counts only for the version it was recorded for; a newer upload starts over. */
function isCurrentVersionFailure(
  failure: { modifiedAt: number } | undefined,
  file: DriveFile,
): boolean {
  if (!failure) return false;
  if (file.modifiedMs == null) return true;
  return Math.abs(failure.modifiedAt - file.modifiedMs / 1000) < 1;
}

type DriveOfflineSets = {
  offlineAvailableIds: ReadonlySet<string>;
  offlinePinnedIds: ReadonlySet<string>;
  offlinePendingSyncIds: ReadonlySet<string>;
  offlineFailedIds: ReadonlySet<string>;
  isResolving: boolean;
};

const EMPTY_SETS: DriveOfflineSets = {
  offlineAvailableIds: new Set(),
  offlinePinnedIds: new Set(),
  offlinePendingSyncIds: new Set(),
  offlineFailedIds: new Set(),
  isResolving: false,
};

export function useDriveOfflineAvailability(
  files: readonly DriveFile[],
  enabled: boolean,
  username: string | null | undefined,
): {
  offlineAvailableIds: ReadonlySet<string>;
  offlinePinnedIds: ReadonlySet<string>;
  offlinePendingSyncIds: ReadonlySet<string>;
  offlineFailedIds: ReadonlySet<string>;
  isResolving: boolean;
  refresh: () => void;
} {
  const { online } = useConnectivity();
  // One state value: a pass that finds what is on screen already is one bailed-out update.
  const [state, setState] = useState<DriveOfflineSets>(EMPTY_SETS);
  const update = useCallback(
    (patch: Partial<DriveOfflineSets>) =>
      setState((prev) => shareUnchanged(prev, { ...prev, ...patch })),
    [],
  );
  const [settingsVersion, setSettingsVersion] = useState(0);
  /**
   * Runs the pass again for the current files. A re-run renders nothing until its
   * sets are known, and nothing at all when they did not change: the content copy
   * asks for one every few seconds while it runs in the background (#3270).
   */
  const rerun = useRef<() => void>(() => undefined);

  const fileKeys = useMemo(
    () => files.map((file) => `${file.id}:${file.apiPath ?? ""}`).join("|"),
    [files],
  );

  const refresh = useCallback(() => rerun.current(), []);

  useEffect(() => {
    return subscribeOfflineDeviceContentSettings(() => {
      setSettingsVersion((value) => value + 1);
    });
  }, []);

  useEffect(() => {
    if (!enabled || !username || files.length === 0) {
      update(EMPTY_SETS);
      rerun.current = () => undefined;
      return;
    }

    let cancelled = false;
    let started = 0;
    let applied = 0;

    const resolve = async () => {
      const mine = ++started;
      const settings = readOfflineDeviceContentSettings();
      const failures = await readDriveContentFailures(username);
      const outboxRows = await listOutboxMutationsForDomain(username, DRIVE_DOMAIN);
      const outboxPendingPaths = new Set<string>();
      for (const row of outboxRows) {
        const path = driveOutboxApiPath(row);
        if (path) outboxPendingPaths.add(path);
      }

      const available = new Set<string>();
      const pinned = new Set<string>();
      const pending = new Set<string>();
      const failed = new Set<string>();

      await Promise.all(
        files.map(async (file) => {
          const apiPath = fileApiPath(file);
          if (!apiPath) return;

          if (outboxPendingPaths.has(apiPath)) {
            pending.add(file.id);
          }

          const failure = failures[apiPath.replace(/^\/+/, "")];
          const state = driveRowOfflineState({
            hasLocal: await hasOfflineFileContent(username, apiPath),
            isFolder: file.kind === "folder",
            sizeBytes: parseFileSizeBytes(file),
            queued: isDriveContentQueued(username, apiPath),
            failed: isCurrentVersionFailure(failure, file),
            online,
            settings,
          });
          if (state === "available") available.add(file.id);
          else if (state === "syncing") pending.add(file.id);
          else if (state === "failed") failed.add(file.id);
          else if (state === "too-large") pinned.add(file.id);
        }),
      );

      // Any pass newer than the one on screen lands, so frequent re-runs never starve it.
      if (cancelled || mine <= applied) return;
      applied = mine;
      // A re-read while the content copy runs usually finds the same sets: keep them,
      // so the rows do not re-render for nothing (#3270).
      update({
        offlineAvailableIds: available,
        offlinePinnedIds: pinned,
        offlinePendingSyncIds: pending,
        offlineFailedIds: failed,
        isResolving: false,
      });
    };
    rerun.current = () => void resolve();
    update({ isResolving: true });
    void resolve();

    return () => {
      cancelled = true;
      rerun.current = () => undefined;
    };
  }, [enabled, fileKeys, files, online, settingsVersion, update, username]);

  // Stored blobs do not change the file list: re-read when the copy's queue
  // or failures change, throttled so a fast run does not re-render every file.
  useEffect(() => {
    if (!enabled || !username) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeDriveContentRunState(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        rerun.current();
      }, RUN_STATE_REFRESH_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [enabled, username]);

  return useMemo(() => ({ ...state, refresh }), [state, refresh]);
}

export function useDriveOfflineOpenGuard(
  files: readonly DriveFile[],
  offlineAvailableIds: ReadonlySet<string>,
  enabled: boolean,
): (file: DriveFile) => boolean {
  const { online } = useConnectivity();
  return useCallback(
    (file: DriveFile) => {
      if (!enabled || online || file.kind === "folder") return true;
      return offlineAvailableIds.has(file.id);
    },
    [enabled, offlineAvailableIds, online],
  );
}
