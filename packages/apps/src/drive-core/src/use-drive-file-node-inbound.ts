import { useCallback, useEffect, useRef } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { driveInboundLabels } from "@/lib/offline/drive/drive-inbound-labels";
import { wgwIsGuestSession } from "@/lib/api/wgw/http";
import { useJmapStateChange } from "@/lib/api/wgw/use-jmap-state-change";
import {
  notifyDriveRemoteChange,
  syncDriveFileNodesIfStale,
} from "@/lib/offline/drive/drive-file-node-push";
import {
  syncDriveInboundFromFileNodes,
  type DriveInboundSyncResult,
} from "@/lib/offline/drive/drive-inbound-sync";
import { NO_PUSH_TYPES } from "@/lib/api/wgw/no-push-types";

const PUSH_TYPES = ["FileNode"] as const;

function shownPaths(paths: readonly string[]): string {
  return paths.map((path) => (path.startsWith("/") ? path : `/${path}`)).join(", ");
}

/**
 * FileNode/changes on app start, whenever `refreshKey` changes, and on a
 * pushed `FileNode` state that differs from the stored token (#1663).
 * Callers bump `refreshKey` from `useOfflineReconnectFlush`'s `afterFlush`
 * so inbound runs after the outbox flush. No timer and no poll: without push
 * the folder listings still load on navigation. A pull that changed something
 * tells the open listings of every tab, as a push does.
 */
export function useDriveFileNodeInbound(
  username: string | null | undefined,
  refreshKey: number,
  /** Called once the pull for `refreshKey` finished, whether it worked or not. */
  onSettled?: (refreshKey: number) => void,
): void {
  const { show } = useAppToast();
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const showKept = useCallback(
    (result: DriveInboundSyncResult) => {
      if (result.keptUnsavedPaths.length === 0) return;
      show(driveInboundLabels.keptUnsavedDocumentTitle, {
        description: driveInboundLabels.keptUnsavedDocumentMessage(
          shownPaths(result.keptUnsavedPaths),
          result.keptUnsavedPaths.length,
        ),
      });
    },
    [show],
  );

  // A share-link guest has no offline Drive; its shell username is the
  // share owner's, whose offline data this device must not touch.
  const owner = username && !wgwIsGuestSession() ? username : null;

  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    void syncDriveInboundFromFileNodes(owner)
      .then((result) => {
        // This pull can take a change before its push arrives. The push then
        // finds the token current and tells nobody, so the open listings of
        // every tab must hear it from here.
        if (result.changed || result.listedChanges) notifyDriveRemoteChange(owner);
        if (!cancelled) showKept(result);
      })
      .catch((error: unknown) => {
        console.warn("[drive-inbound] FileNode sync failed", error);
      })
      .finally(() => {
        if (!cancelled) onSettledRef.current?.(refreshKey);
      });
    return () => {
      cancelled = true;
    };
  }, [owner, refreshKey, showKept]);

  useJmapStateChange(owner ? PUSH_TYPES : NO_PUSH_TYPES, (states) =>
    owner ? syncDriveFileNodesIfStale(owner, states, showKept) : true,
  );
}
