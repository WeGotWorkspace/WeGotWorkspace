import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Clock } from "lucide-react";
import type { ActionBarAction } from "@/action-bar/src/action-bar";
import { wgwIsGuestSession } from "@/lib/api/wgw/http";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import type { DriveFile } from "@/lib/files/drive-models";
import { useVersionHistoryHost } from "./use-version-history-host";
import { versionHistoryLabels as L } from "./version-history-labels";

/**
 * "Version history" in a file list's row menu (Drive, All Docs; Epic #2399): text files
 * only, for people who can edit, never a guest. It opens the shared panel with the file
 * name under the title; a row expands in place and restores on the server.
 */
export function useListVersionHistory({
  openFile,
  dialogSurfaceClassName,
}: {
  /** "Open" on an expanded row: the file in its editor. */
  openFile: (file: DriveFile) => void;
  dialogSurfaceClassName: string;
}): { actionsFor: (file: DriveFile) => ActionBarAction[]; panel: ReactNode } {
  const [target, setTarget] = useState<DriveFile | null>(null);
  const guest = wgwIsGuestSession();
  const close = useCallback(() => setTarget(null), []);
  const path = target?.apiPath ?? null;
  const onOpenFile = useMemo(
    () => (target ? () => openFile(target) : undefined),
    [openFile, target],
  );

  const { panel } = useVersionHistoryHost({
    nodeId: target?.nodeId,
    path,
    open: target !== null,
    onClose: close,
    dialogSurfaceClassName,
    onOpenFile,
    showFileName: true,
  });

  const actionsFor = useCallback(
    (file: DriveFile): ActionBarAction[] =>
      !guest &&
      file.kind !== "folder" &&
      file.nodeId &&
      file.mayEditContent !== false &&
      isDocsCollabEditablePath(file.apiPath ?? null)
        ? [
            {
              id: "version-history",
              label: L.openHistory,
              icon: <Clock aria-hidden />,
              onClick: () => setTarget(file),
            },
          ]
        : [],
    [guest],
  );

  return { actionsFor, panel: target ? panel : null };
}
