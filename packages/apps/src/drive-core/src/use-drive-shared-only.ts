import { useCallback, useEffect, useMemo, useState } from "react";
import {
  buildDriveViewBreadcrumbs,
  buildSharedOnlyFolderBreadcrumbs,
} from "@/drive-core/src/drive-breadcrumbs";
import { driveLabels } from "@/drive-core/src/drive-labels";
import { fetchDriveSharedWithMeListing } from "@/drive-core/src/drive-shared-listing";
import { fetchDriveStarredListing } from "@/drive-core/src/drive-starred-listing";
import type { DriveViewState } from "@/drive-core/src/use-drive-tree-rows";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import type { DriveFile, ViewKey } from "@/lib/files/drive-models";
import { uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import type { DriveAPIOperations, DriveShareOperations } from "@/lib/files/drive-types";
import { useLivePull } from "@/lib/live/use-live-pull";

export type DriveSharedOnly = {
  /** Someone from outside: Drive shows only Shared with me (Epic #2840). */
  only: boolean;
  /** Shared with me or Starred is open for them: its rows and state come from here. */
  active: boolean;
  /** The open view's rows, read from the server; null while loading. */
  rows: DriveFile[] | null;
  state: DriveViewState;
  retry: () => void;
  /** The shared folders (UI paths), the top of their folder views; null for members. */
  roots: readonly string[] | null;
};

/**
 * Drive for someone from outside: Shared with me and Starred, read from the server each time
 * the view opens (they keep no file tree on the device). A failure shows the retry pane.
 * The shared folders are read for the breadcrumbs whatever view is open.
 */
export function useDriveSharedOnly(
  operations: DriveAPIOperations | undefined,
  shareOperations: DriveShareOperations | undefined,
  username: string,
  view: ViewKey,
): DriveSharedOnly {
  const only = Boolean(operations) && isExternalAccount();
  const [rows, setRows] = useState<DriveFile[] | null>(null);
  const [starredRows, setStarredRows] = useState<DriveFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const starredOpen = only && view.type === "starred";
  useEffect(() => {
    if (!only || !shareOperations || !operations || !username.trim()) return;
    const controller = new AbortController();
    const signal = controller.signal;
    setFailed(false);
    if (starredOpen) setStarredRows(null);
    const read = starredOpen
      ? fetchDriveStarredListing(operations, username, { signal }).then((next) =>
          setStarredRows(next.files),
        )
      : fetchDriveSharedWithMeListing(shareOperations, username, { signal }).then(setRows);
    read.catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt, only, operations, shareOperations, starredOpen, username]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  // A share made or ended for them: Shared with me reads again (#3223).
  useLivePull("FileShares", retry, { enabled: only && Boolean(shareOperations) });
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
  const openRows = starredOpen ? starredRows : rows;
  const state: DriveViewState = failed ? "error" : openRows === null ? "first-sync" : null;
  const active = starredOpen || (only && view.type === "shared");
  return { only, active, rows: openRows, state, retry, roots };
}

/** A Project's folder, for someone who collaborates on it (#2841 chunk G). */
export type DriveProjectFolder = { path: string; label: string };

/**
 * Drive's breadcrumbs; someone from outside starts their folder views at Shared with me, or, inside
 * a Project folder they collaborate on, at the Project.
 */
export function buildDriveShellBreadcrumbs(
  view: ViewKey,
  rootLabels: Readonly<Record<string, string>>,
  sharedRoots: readonly string[] | null,
  projectFolders: readonly DriveProjectFolder[] = [],
) {
  if (view.type === "folder") {
    const folder = projectFolders
      .filter(({ path }) => view.path === path || view.path.startsWith(`${path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (folder) {
      const below = view.path.slice(folder.path.length).split("/").filter(Boolean);
      return [
        { label: folder.label, path: folder.path },
        ...below.map((segment, index) => ({
          label: segment,
          path: [folder.path, ...below.slice(0, index + 1)].join("/"),
        })),
      ];
    }
  }
  if (sharedRoots && view.type === "folder") {
    return buildSharedOnlyFolderBreadcrumbs(
      view.path,
      sharedRoots,
      driveLabels.sidebarSharedWithMe,
    );
  }
  return buildDriveViewBreadcrumbs(view, driveLabels, rootLabels);
}
