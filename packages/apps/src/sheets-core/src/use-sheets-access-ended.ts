import { useCallback, useEffect, useState } from "react";
import { clearDocsCollabOfflinePersistence } from "@/lib/collab/docs-collab-persistence";

export type SheetsAccessEnded = {
  /** The open spreadsheet is gone, or this account no longer has access to it. */
  ended: boolean;
  /** Collab reported the file gone (404) or refused (403) while it was open. */
  end: (path: string) => void;
  /** "Try again": forget the collab report; the caller asks for the rights again. */
  reset: () => void;
};

/**
 * Whether the open spreadsheet ended: the server refused its rights, or collab found it gone
 * or refused while it was open. The app then shows its "could not be found / no longer have
 * access" screen in place of the grid. Someone else's file also loses this device's copy of
 * the document, since nothing in it can be saved any more; the user's own file keeps it.
 */
export function useSheetsAccessEnded({
  filePath,
  refused,
  ownFile,
}: {
  filePath: string | null;
  refused: boolean;
  ownFile: boolean;
}): SheetsAccessEnded {
  const [endedPath, setEndedPath] = useState<string | null>(null);
  const ended = Boolean(filePath) && (refused || endedPath === filePath);

  useEffect(() => {
    if (!ended || !filePath || ownFile) return;
    void clearDocsCollabOfflinePersistence(filePath).catch(() => undefined);
  }, [ended, filePath, ownFile]);

  const end = useCallback((path: string) => setEndedPath(path), []);
  const reset = useCallback(() => setEndedPath(null), []);
  return { ended, end, reset };
}
