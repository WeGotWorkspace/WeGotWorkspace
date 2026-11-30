import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Pencil, Star, StarOff, Trash2 } from "lucide-react";
import { runQueuedBatchAction } from "@/hooks/use-batch-actions";
import { settleAll, useQueuedMutation, type CompletedWriteKeys } from "@/hooks/use-queued-mutation";
import { useAppToast } from "@/hooks/use-app-toast";
import { DRIVE_DELETE_NEEDS_CONNECTION } from "@/lib/offline/drive/drive-hybrid-operations";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { DocsHomeHiddenFiles } from "@/docs-core/src/docs-home-workspace-model";
import type { DriveFile } from "@/lib/files/drive-models";
import { runImmediateDriveBatch } from "@/drive-core/src/run-immediate-drive-batch";
import {
  moveDocsRowsToTrash,
  revertDocsHomeTrash,
  type DocsHomeTrashOfflineSnapshot,
} from "@/docs-core/src/docs-home-trash-undo";
import { apiPathFromUiPath, normalizeApiVirtualPath } from "@/lib/files/drive-path-utils";
import { parentAndName } from "@/lib/files/api-path";
import { joinFileNameForRename, splitFileNameForRename } from "@/lib/files/filename-rename";

const WRITE_QUEUE_DELAY_MS = 2500;

export type DocsHomeRenameState = { id: string; extension: string };
export type DocsHomeMoveState = { ids: string[] };
export type DocsHomeDeleteState = { ids: string[]; permanent?: boolean };

type UseDocsHomeActionsArgs = {
  /** Live drive operations (star/download/rename/move/trash). Undefined in mock-only shells. */
  operations?: DriveAPIOperations;
  /** Currently loaded home files (used to resolve ids → api paths). */
  files: DriveFile[];
  /** Current user handle, for resolving My Drive / group api paths on move. */
  username: string;
  /** Known group roots, so move destinations under `Groups/*` resolve correctly. */
  groupRoots: string[];
  /** When set, enables offline trash undo (outbox + listing cache reversal). */
  offlineUsername?: string | null;
  /** Refresh offline pin/availability badges after trash or undo. */
  onAvailabilityChanged?: () => void;
  /** Refresh the home list after a mutation that changes the listing. */
  reload: () => void;
  /** When true, delete confirms permanently remove files instead of moving to Trash. */
  inTrashView?: boolean;
  /**
   * Bump to read the stars again, e.g. after a reconnect's queued writes reached
   * the server: a read when the connection came back can predate them (#1563).
   */
  starsRefreshKey?: number;
};

function filesWithApiPath(
  ids: readonly string[],
  fileById: (id: string) => DriveFile | undefined,
): DriveFile[] {
  return ids.map((id) => fileById(id)).filter((file): file is DriveFile => !!file?.apiPath);
}

/** A Doc moved back out of Trash gets its old row id again: stop hiding it (#1563). */
function unhideArrivedFiles(
  hidden: DocsHomeHiddenFiles,
  destination: string,
  moved: readonly DriveFile[],
): DocsHomeHiddenFiles {
  const arrived = moved.map((file) =>
    normalizeApiVirtualPath(`${destination}/${file.title}`).replace(/^\/+/, ""),
  );
  // Tree rows are keyed by their API path (#2063 C4); server listing rows end in `:<path>`.
  const isArrived = (id: string) =>
    arrived.some((path) => id === `/${path}` || id.endsWith(`:${path}`));
  const next: DocsHomeHiddenFiles = new Map([...hidden].filter(([id]) => !isArrived(id)));
  return next.size === hidden.size ? hidden : next;
}

/** Deleting for good is never queued offline: say so instead of hiding the row (#1563). */
function permanentDeleteNeedsConnection(
  state: DocsHomeDeleteState,
  offlineUsername: string | null | undefined,
  showError: (message: string) => void,
): boolean {
  if (!state.permanent || !offlineUsername || getConnectivitySnapshot()) return false;
  showError(DRIVE_DELETE_NEEDS_CONNECTION);
  return true;
}

async function revertStars(
  operations: DriveAPIOperations,
  paths: string[],
  starred: boolean,
  completedKeys: CompletedWriteKeys,
) {
  await Promise.all(
    paths
      .filter((path) => !completedKeys || completedKeys.has(path))
      .map((path) => operations.setStar({ path, starred })),
  );
}

export function useDocsHomeActions({
  operations,
  files,
  username,
  groupRoots,
  offlineUsername = null,
  onAvailabilityChanged,
  reload,
  inTrashView = false,
  starsRefreshKey = 0,
}: UseDocsHomeActionsArgs) {
  const { show, showError } = useAppToast();
  const showMutationError = useCallback(
    (fallback = "Could not move this file to Trash.") => showError(fallback),
    [showError],
  );
  const { queueMutation, undoLatest } = useQueuedMutation({
    delayMs: WRITE_QUEUE_DELAY_MS,
    onMutationError: showMutationError,
  });
  const [hiddenFileIds, setHiddenFileIds] = useState<DocsHomeHiddenFiles>(() => new Map());

  const filesById = useMemo(() => {
    const map = new Map<string, DriveFile>();
    for (const file of files) map.set(file.id, file);
    return map;
  }, [files]);
  const fileById = useCallback((id: string) => filesById.get(id), [filesById]);

  const groupRootNames = useMemo(() => new Set(groupRoots), [groupRoots]);

  const [starredPaths, setStarredPaths] = useState<Set<string>>(new Set());
  const [starsReady, setStarsReady] = useState(!operations);
  const [renameState, setRenameState] = useState<DocsHomeRenameState | null>(null);
  const [renameName, setRenameName] = useState("");
  const [moveState, setMoveState] = useState<DocsHomeMoveState | null>(null);
  const [deleteState, setDeleteState] = useState<DocsHomeDeleteState | null>(null);

  const starsOperationsRef = useRef<typeof operations>(undefined);
  useEffect(() => {
    if (!operations) return void setStarsReady(true);
    // A refresh (another tab starred something) keeps the Starred view filtered while it reads.
    if (starsOperationsRef.current !== operations) setStarsReady(false);
    starsOperationsRef.current = operations;
    const controller = new AbortController();
    void operations
      .listStars({ signal: controller.signal })
      .then((paths) => {
        if (controller.signal.aborted) return;
        setStarredPaths(new Set(paths.map((path) => normalizeApiVirtualPath(path))));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) setStarsReady(true);
      });
    return () => controller.abort();
  }, [operations, starsRefreshKey]);

  /** Star map keyed by file id (search ids differ from api paths, so resolve per file). */
  const starred = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const file of files) {
      if (file.apiPath && starredPaths.has(normalizeApiVirtualPath(file.apiPath))) {
        map[file.id] = true;
      }
    }
    return map;
  }, [files, starredPaths]);

  const onStar = useCallback(
    (id: string) => {
      const file = fileById(id);
      const apiPath = file?.apiPath ? normalizeApiVirtualPath(file.apiPath) : null;
      if (!apiPath) return;
      const beforeStarred = starredPaths.has(apiPath);
      const next = !beforeStarred;
      const toastIcon = next ? (
        <Star className="size-4" fill="currentColor" />
      ) : (
        <StarOff className="size-4" />
      );
      setStarredPaths((prev) => {
        const updated = new Set(prev);
        if (next) updated.add(apiPath);
        else updated.delete(apiPath);
        return updated;
      });
      // Match Drive: offline/mock → regular toast; live → undoable toast only.
      if (!operations) {
        show(next ? "Starred" : "Unstarred", { icon: toastIcon });
        return;
      }
      const rollback = () => {
        setStarredPaths((prev) => {
          const updated = new Set(prev);
          if (beforeStarred) updated.add(apiPath);
          else updated.delete(apiPath);
          return updated;
        });
      };
      queueMutation({
        key: `docs:star:${id}`,
        toastMessage: next ? "Starred" : "Unstarred",
        icon: toastIcon,
        execute: async (signal) => {
          await operations.setStar({ path: apiPath, starred: next }, { signal });
        },
        revert: () => operations.setStar({ path: apiPath, starred: beforeStarred }),
        undo: rollback,
        onError: () => {
          rollback();
          showError("Could not update star.");
        },
        undoToastMessage: "Star change undone.",
      });
    },
    [fileById, operations, queueMutation, show, showError, starredPaths],
  );

  const onDownload = useCallback(
    (file: DriveFile) => {
      if (!operations || !file.apiPath) return;
      void operations
        .downloadFile(file.apiPath)
        .then(() => show("Download started", { icon: <Download className="size-4" /> }))
        .catch((error: unknown) => {
          showError(error instanceof Error ? error.message : "Could not download this file.");
        });
    },
    [operations, show, showError],
  );

  const onRename = useCallback((file: DriveFile) => {
    const { baseName, extension, hasExtension } = splitFileNameForRename(file.title);
    setRenameState({ id: file.id, extension: hasExtension ? extension : "" });
    setRenameName(baseName);
  }, []);

  const closeRename = useCallback(() => {
    setRenameState(null);
    setRenameName("");
  }, []);

  const submitRename = useCallback(() => {
    if (!renameState) return;
    const file = fileById(renameState.id);
    const apiPath = file?.apiPath ? normalizeApiVirtualPath(file.apiPath) : null;
    const nextName = renameState.extension
      ? joinFileNameForRename(renameName, renameState.extension)
      : renameName.trim();
    if (!file || !apiPath || !nextName || nextName === file.title) {
      closeRename();
      return;
    }
    closeRename();
    if (!operations) return;
    const { destination } = parentAndName(apiPath);
    void operations
      .renameItem({ destination, from: apiPath, to: nextName })
      .then(() => {
        show(`Renamed to “${nextName}”`, { icon: <Pencil className="size-4" /> });
        reload();
      })
      .catch((error: unknown) => {
        showError(error instanceof Error ? error.message : "Could not rename this file.");
      });
  }, [closeRename, fileById, operations, reload, renameName, renameState, show, showError]);

  const onMove = useCallback((file: DriveFile) => setMoveState({ ids: [file.id] }), []);
  const closeMove = useCallback(() => setMoveState(null), []);

  const requestMoveSelected = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setMoveState({ ids });
  }, []);

  const confirmMove = useCallback(
    (destinationUiPath: string) => {
      const state = moveState;
      closeMove();
      if (!state || !operations) return;
      const rows = filesWithApiPath(state.ids, fileById);
      if (rows.length === 0) return;
      const destination = apiPathFromUiPath(destinationUiPath, username, groupRootNames);
      void (async () => {
        try {
          for (const file of rows) {
            const apiPath = normalizeApiVirtualPath(file.apiPath!);
            await operations.renameItem({ destination, from: apiPath, to: file.title });
          }
          setHiddenFileIds((prev) => unhideArrivedFiles(prev, destination, rows));
          show(rows.length === 1 ? `Moved “${rows[0]!.title}”` : `Moved ${rows.length} files`);
          reload();
        } catch (error: unknown) {
          showError(error instanceof Error ? error.message : "Could not move this file.");
        }
      })();
    },
    [closeMove, fileById, groupRootNames, moveState, operations, reload, show, showError, username],
  );

  const onTrash = useCallback(
    (file: DriveFile) => setDeleteState({ ids: [file.id], permanent: inTrashView }),
    [inTrashView],
  );
  const closeDelete = useCallback(() => setDeleteState(null), []);

  const requestDeleteSelected = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setDeleteState({ ids, permanent: inTrashView });
    },
    [inTrashView],
  );

  const confirmTrash = useCallback(() => {
    const state = deleteState;
    closeDelete();
    if (!state || !operations) return;
    const rows = filesWithApiPath(state.ids, fileById);
    if (rows.length === 0) return;
    if (permanentDeleteNeedsConnection(state, offlineUsername, showError)) return;

    const ids = rows.map((file) => file.id);
    setHiddenFileIds((prev) => {
      const next = new Map(prev);
      for (const file of rows) next.set(file.id, file.nodeId);
      return next;
    });

    const rollbackUi = () => {
      setHiddenFileIds((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      reload();
    };

    if (state.permanent) {
      runQueuedBatchAction({
        queueMutation,
        key: `docs:delete:${ids.slice().sort().join(",")}`,
        toastMessage:
          rows.length === 1 ? `Deleted “${rows[0]!.title}”` : `Deleted ${rows.length} files`,
        icon: <Trash2 className="size-4" />,
        undoToastMessage: "Delete undone.",
        rollback: rollbackUi,
        // A permanent delete cannot be taken back: it waits, and Undo cancels it.
        irreversible: true,
        execute: async (signal) => {
          await operations.deleteItems(
            rows.map((file) => normalizeApiVirtualPath(file.apiPath!)),
            { signal },
          );
          reload();
          onAvailabilityChanged?.();
        },
      });
      return;
    }

    const trashedNameById = new Map<string, string>();
    let offlineSnapshots: DocsHomeTrashOfflineSnapshot[] = [];

    runImmediateDriveBatch({
      queueMutation,
      key: `docs:trash:${ids.slice().sort().join(",")}`,
      toastMessage:
        rows.length === 1
          ? `Moved “${rows[0]!.title}” to Trash`
          : `Moved ${rows.length} files to Trash`,
      icon: <Trash2 className="size-4" />,
      undoToastMessage: "Move to trash undone.",
      rollback: rollbackUi,
      execute: async (stop, markCompleted) => {
        const trashed = { username, groupRoots: groupRootNames, offlineUsername, stop };
        await moveDocsRowsToTrash(operations, rows, trashed, {
          trashedNameById,
          markCompleted,
          onSnapshots: (snapshots) => (offlineSnapshots = snapshots),
        });
        reload();
        onAvailabilityChanged?.();
      },
      revert: (completedKeys) =>
        revertDocsHomeTrash({
          operations,
          rows,
          trashedNameById,
          completedKeys,
          username,
          groupRoots: groupRootNames,
          offlineUsername,
          offlineSnapshots,
          show,
          showError,
          reload,
          onAvailabilityChanged,
        }),
    });
  }, [
    closeDelete,
    deleteState,
    fileById,
    groupRootNames,
    offlineUsername,
    onAvailabilityChanged,
    operations,
    queueMutation,
    reload,
    show,
    showError,
    username,
  ]);

  const batchStar = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const rows = ids
        .map((id) => fileById(id))
        .filter((file): file is DriveFile => !!file?.apiPath);
      if (rows.length === 0) return;

      const nextValue = !ids.every((id) => {
        const file = fileById(id);
        const apiPath = file?.apiPath ? normalizeApiVirtualPath(file.apiPath) : null;
        return apiPath ? starredPaths.has(apiPath) : false;
      });

      const previousPaths = new Set(starredPaths);
      const starChanges = rows
        .map((file) => normalizeApiVirtualPath(file.apiPath!))
        .filter((path) => previousPaths.has(path) !== nextValue);
      const toastIcon = nextValue ? (
        <Star className="size-4" fill="currentColor" />
      ) : (
        <StarOff className="size-4" />
      );

      setStarredPaths((prev) => {
        const updated = new Set(prev);
        for (const file of rows) {
          const apiPath = normalizeApiVirtualPath(file.apiPath!);
          if (nextValue) updated.add(apiPath);
          else updated.delete(apiPath);
        }
        return updated;
      });

      if (!operations) {
        show(nextValue ? "Starred" : "Unstarred", { icon: toastIcon });
        return;
      }

      runQueuedBatchAction({
        queueMutation,
        key: `docs:batch-star:${ids.slice().sort().join(",")}`,
        toastMessage: nextValue ? "Starred" : "Unstarred",
        icon: toastIcon,
        execute: async (signal, markCompleted) => {
          await settleAll(
            rows.map(async (file) => {
              const path = normalizeApiVirtualPath(file.apiPath!);
              await operations.setStar({ path, starred: nextValue }, { signal });
              markCompleted(path);
            }),
          );
        },
        revert: (completedKeys) => revertStars(operations, starChanges, !nextValue, completedKeys),
        rollback: () => setStarredPaths(previousPaths),
        undoToastMessage: "Star changes undone.",
      });
    },
    [fileById, operations, queueMutation, show, starredPaths],
  );

  return {
    starred,
    starredPaths,
    starsReady,
    fileById,
    hiddenFileIds,
    undoLatest,
    queueMutation,
    onStar,
    onDownload,
    onRename,
    onMove,
    onTrash,
    renameState,
    renameName,
    setRenameName,
    submitRename,
    closeRename,
    moveState,
    closeMove,
    confirmMove,
    deleteState,
    closeDelete,
    confirmTrash,
    batchStar,
    requestMoveSelected,
    requestDeleteSelected,
  };
}

export type DocsHomeActions = ReturnType<typeof useDocsHomeActions>;
