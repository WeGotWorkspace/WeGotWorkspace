import { useCallback, useEffect, useRef, useState } from "react";
import { driveStarredPathMap } from "@/drive-core/src/drive-starred-listing";
import type { DriveAPIOperations } from "@/lib/files/drive-types";

/**
 * Drive's star set: read from the operations when Drive opens and when the account changes.
 * `skip` (a share-link guest, someone from outside) keeps it empty: they star nothing.
 */
export function useDriveStarred(
  operations: DriveAPIOperations | undefined,
  skip: boolean,
  username: string,
  showError: (message: string) => void,
) {
  const [starred, setStarred] = useState<Record<string, boolean>>({});
  const loadVersionRef = useRef(0);

  const reload = useCallback(() => {
    if (!operations) return;
    const requestVersion = loadVersionRef.current + 1;
    loadVersionRef.current = requestVersion;
    // The hybrid operations store the star set on the device; the Starred view reads it there.
    void operations
      .listStars()
      .then((paths) => {
        if (requestVersion !== loadVersionRef.current) return;
        setStarred(driveStarredPathMap(paths));
      })
      .catch((error: unknown) => {
        if (requestVersion !== loadVersionRef.current) return;
        const message = error instanceof Error ? error.message : String(error);
        showError(message);
      });
  }, [operations, showError]);

  useEffect(() => {
    if (!operations) return;
    if (skip) {
      setStarred((previous) => (Object.keys(previous).length === 0 ? previous : {}));
      return;
    }
    reload();
  }, [operations, skip, username, reload]);

  return { starred, setStarred, reload };
}
