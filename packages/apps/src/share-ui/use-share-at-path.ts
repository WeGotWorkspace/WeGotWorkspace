import { useCallback, useEffect, useRef, useState } from "react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { useLivePull } from "@/lib/live/use-live-pull";

type UseShareAtPathArgs = {
  path: string;
  operations: DriveShareOperations;
  enabled?: boolean;
};

/** The last answer, with the path it is for: another file's rights never stand in for this one. */
type Answer = { path: string; data: DriveShareAtPath | null; error: string | null };

/**
 * The sharing view of `path`. `loading` is true from the first render until the first answer
 * for this path, and while a read runs. A later read (a push ring, a refetch after a change)
 * does not hide the answer already shown, and an answer that arrives does not wait for a newer
 * read still under way: the first one in is shown, and only an older one never replaces a newer.
 */
export function useShareAtPath({ path, operations, enabled = true }: UseShareAtPathArgs) {
  const active = enabled && path.trim() !== "";
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [running, setRunning] = useState<{ path: string; count: number }>({ path: "", count: 0 });
  const currentPath = useRef(path);
  const requestIdRef = useRef(0);
  const appliedRef = useRef<{ path: string; id: number }>({ path: "", id: 0 });

  useEffect(() => {
    currentPath.current = path;
  }, [path]);

  const refetch = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    const requestPath = path;
    setRunning((now) =>
      now.path === requestPath
        ? { path: requestPath, count: now.count + 1 }
        : { path: requestPath, count: 1 },
    );
    // An answer for the path still shown, and not older than the one shown.
    const fresh = () =>
      currentPath.current === requestPath &&
      !(appliedRef.current.path === requestPath && appliedRef.current.id > requestId);
    const applied = () => {
      appliedRef.current = { path: requestPath, id: requestId };
    };
    try {
      const result = await operations.getAtPath(requestPath);
      if (fresh()) {
        applied();
        setAnswer({ path: requestPath, data: result, error: null });
      }
      return result;
    } catch (cause) {
      if (fresh()) {
        // Not `applied()`: a failure must not make an older read still in flight look stale.
        const message = cause instanceof Error ? cause.message : "Failed to load share data";
        // A failed re-read keeps the answer already shown for this path.
        setAnswer((shown) => ({
          path: requestPath,
          data: shown?.path === requestPath ? shown.data : null,
          error: message,
        }));
      }
      return null;
    } finally {
      setRunning((now) =>
        now.path === requestPath ? { path: requestPath, count: Math.max(0, now.count - 1) } : now,
      );
    }
  }, [operations, path]);

  useEffect(() => {
    if (!active) return;
    void refetch();
  }, [active, refetch]);

  // A share changed in another tab or by someone else: read the dialog again (#3223).
  useLivePull(
    "FileShares",
    async () => {
      await refetch();
    },
    { enabled: active, scope: path },
  );

  const shown = active && answer?.path === path ? answer : null;
  const reading = running.path === path && running.count > 0;
  return {
    data: shown?.data ?? null,
    loading: active && (shown === null || reading),
    error: shown?.error ?? null,
    refetch,
  };
}
