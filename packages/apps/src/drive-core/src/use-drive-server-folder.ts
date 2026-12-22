import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  mergeDriveFolderListing,
  refreshDriveFolderListing,
} from "@/drive-core/src/drive-batch-utils";
import type { DriveFile, ViewKey } from "@/lib/files/drive-models";
import { apiPathFromUiPath, uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { useLivePull } from "@/lib/live/use-live-pull";

export type UseDriveServerFolderArgs = {
  /** False when the view reads the local tree instead. */
  enabled: boolean;
  operations?: DriveAPIOperations;
  folderViewPath: string | null;
  currentUsername: string;
  groupRootNames: Set<string>;
  setFiles: Dispatch<SetStateAction<DriveFile[]>>;
  commitView: (view: ViewKey) => void;
  showError: (message: string) => void;
  /** UI path of the folder the boot listing already holds; its first open sends nothing. */
  bootFolderPath: string | null;
};

export type DriveServerFolderState = {
  /** The open folder has not loaded yet. */
  pending: boolean;
  /** The open folder's listing failed: never shown as empty. */
  failed: boolean;
  retry: () => void;
};

/**
 * Folder rows for sessions without a local tree (share-link guests, people from
 * outside): one `changeDir` per opened folder, and one `listDirectory` when a
 * pushed `FileNode` state differs from the last one, so someone else's change
 * shows without navigating (#2983). Members never get here; their folders come from
 * the tree (#2063 C3).
 */
export function useDriveServerFolder({
  enabled,
  operations,
  folderViewPath,
  currentUsername,
  groupRootNames,
  setFiles,
  commitView,
  showError,
  bootFolderPath,
}: UseDriveServerFolderArgs): DriveServerFolderState {
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const bootUsedRef = useRef(false);
  const callbacks = useRef({ commitView, showError });
  callbacks.current = { commitView, showError };
  const groupRootsRef = useRef(groupRootNames);
  groupRootsRef.current = groupRootNames;
  const open = enabled && !!operations && folderViewPath !== null;

  // Someone else's change: list the open folder again, quietly. The hub does not
  // replay the current state to a new subscriber, so the first ring may already
  // be the change: it lists too, and only a state already listed for is skipped.
  const latestRef = useRef({ operations, folderViewPath, currentUsername });
  latestRef.current = { operations, folderViewPath, currentUsername };
  const handledStateRef = useRef<string | null>(null);
  // One ticket per listing; a listing writes no rows once a newer one has written its own.
  const listingTicketRef = useRef(0);
  const writtenTicketRef = useRef(0);
  useLivePull(
    "DriveFileNodes",
    async ({ states }) => {
      const pushed = states.FileNode;
      if (pushed === undefined || pushed === handledStateRef.current) return true;
      const {
        operations: ops,
        folderViewPath: folder,
        currentUsername: username,
      } = latestRef.current;
      if (!ops || folder === null) return true;
      const ticket = ++listingTicketRef.current;
      try {
        // listDirectory: a late pull must not move the operations' working directory.
        const data = await ops.listDirectory(
          apiPathFromUiPath(folder, username, groupRootsRef.current),
        );
        // The folder moved on, or a newer listing already wrote rows.
        if (latestRef.current.folderViewPath === folder && ticket > writtenTicketRef.current) {
          writtenTicketRef.current = ticket;
          setFiles((previous) => refreshDriveFolderListing(previous, data, username, false));
        }
        handledStateRef.current = pushed;
        return true;
      } catch {
        // Not confirmed: the server sends the type again.
        return false;
      }
    },
    { enabled: open },
  );

  useEffect(() => {
    if (!enabled || !operations || !currentUsername.trim()) return;
    const firstOpen = !bootUsedRef.current;
    bootUsedRef.current = true;
    if (folderViewPath === null) return;
    if (firstOpen && bootFolderPath === folderViewPath) {
      setLoadedPath(folderViewPath);
      return;
    }
    setFailedPath(null);
    const controller = new AbortController();
    const apiPath = apiPathFromUiPath(folderViewPath, currentUsername, groupRootsRef.current);
    const ticket = ++listingTicketRef.current;
    void operations
      .changeDir(apiPath, { signal: controller.signal })
      .then((data) => {
        const resolved = uiPathFromApiPath(data.cwd, currentUsername);
        if (ticket > writtenTicketRef.current) {
          writtenTicketRef.current = ticket;
          setFiles((previous) => mergeDriveFolderListing(previous, data, currentUsername));
        }
        setLoadedPath(resolved);
        if (resolved !== folderViewPath)
          callbacks.current.commitView({ type: "folder", path: resolved });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFailedPath(folderViewPath);
        callbacks.current.showError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [attempt, bootFolderPath, currentUsername, enabled, folderViewPath, operations, setFiles]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const failed = open && failedPath === folderViewPath;
  return { pending: open && !failed && loadedPath !== folderViewPath, failed, retry };
}
