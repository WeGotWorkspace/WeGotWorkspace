import { useCallback, useEffect, useMemo, useState } from "react";
import {
  buildDriveViewBreadcrumbs,
  buildSharedOnlyFolderBreadcrumbs,
} from "@/drive-core/src/drive-breadcrumbs";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { fetchDriveSharedWithMeListing } from "@/drive-core/src/drive-shared-listing";
import type { DriveViewState } from "@/drive-core/src/use-drive-tree-rows";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import type { DriveFile, ViewKey } from "@/lib/files/drive-models";
import { uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import type { DriveAPIOperations, DriveShareOperations } from "@/lib/files/drive-types";

export type DriveSharedOnly = {
  /** Someone from outside: Drive shows only Shared with me (Epic #2840). */
  only: boolean;
  /** The Shared with me view is open for them: its rows and state come from here. */
  active: boolean;
  /** Shared with me, read from the server; null while loading. */
  rows: DriveFile[] | null;
  state: DriveViewState;
  retry: () => void;
  /** The shared folders (UI paths), the top of their folder views; null for members. */
  roots: readonly string[] | null;
};

/**
 * Drive for someone from outside: Shared with me, read from the server each time Drive opens
 * (they keep no file tree on the device). A failure shows the retry pane, never "empty".
 */
export function useDriveSharedOnly(
  operations: DriveAPIOperations | undefined,
  shareOperations: DriveShareOperations | undefined,
  username: string,
  view: ViewKey,
): DriveSharedOnly {
  const only = Boolean(operations) && isExternalAccount();
  const [rows, setRows] = useState<DriveFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!only || !shareOperations || !username.trim()) return;
    const controller = new AbortController();
    setFailed(false);
    void fetchDriveSharedWithMeListing(shareOperations, username, { signal: controller.signal })
      .then((next) => setRows(next))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt, only, shareOperations, username]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const roots = useMemo(
    () =>
      only
        ? (rows ?? []).flatMap((file) =>
            file.kind === "folder" && file.apiPath
              ? [uiPathFromApiPath(file.apiPath, username)]
              : [],
          )
        : null,
    [only, rows, username],
  );
  const state: DriveViewState = failed ? "error" : rows === null ? "first-sync" : null;
  return { only, active: only && view.type === "shared", rows, state, retry, roots };
}

/** Drive's breadcrumbs; someone from outside starts their folder views at Shared with me. */
export function buildDriveShellBreadcrumbs(
  view: ViewKey,
  rootLabels: Readonly<Record<string, string>>,
  sharedRoots: readonly string[] | null,
) {
  if (sharedRoots && view.type === "folder") {
    return buildSharedOnlyFolderBreadcrumbs(
      view.path,
      sharedRoots,
      driveLabels.sidebarSharedWithMe,
    );
  }
  return buildDriveViewBreadcrumbs(view, driveLabels, rootLabels);
}
