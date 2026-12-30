import { useCallback, useEffect, useRef, useState } from "react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { useConnectivity } from "@/hooks/use-connectivity";
import { useLivePull } from "@/lib/live/use-live-pull";

type UseShareAtPathArgs = {
  path: string;
  operations: DriveShareOperations;
  enabled?: boolean;
};

/**
 * The last answer, with the path it is for: another file's rights never stand in for this one.
 * `final` marks a refusal (see {@link isFinalShareRefusal}) that a retry would only repeat.
 */
type Answer = {
  path: string;
  /** Which read gave this answer; a later successful read has a higher one. */
  id?: number;
  data: DriveShareAtPath | null;
  error: string | null;
  final?: boolean;
};

/** Waits between retries after a failed read: 1 s, doubling, at most 30 s. */
export function shareReadRetryMs(failures: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, Math.min(failures - 1, 5)));
}

/**
 * The server's answer, not a failure to reach it: a 4xx other than a timeout or a rate
 * limit. A network error (no status) and a 5xx are worth another try.
 */
export function isFinalShareRefusal(cause: unknown): boolean {
  const status = (cause as { status?: unknown } | null)?.status;
  return (
    typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429
  );
}

/**
 * The sharing view of `path`. `loading` is true from the first render until the first answer
 * for this path, and while a read runs. A later read (a push ring, a refetch after a change)
 * does not hide the answer already shown, and an answer that arrives does not wait for a newer
 * read still under way: the first one in is shown, and only an older one never replaces a newer.
 * A failed read is retried with backoff, and at once when the connection comes back.
 */
export function useShareAtPath({ path, operations, enabled = true }: UseShareAtPathArgs) {
  const active = enabled && path.trim() !== "";
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [running, setRunning] = useState<{ path: string; count: number }>({ path: "", count: 0 });
  const currentPath = useRef(path);
  const requestIdRef = useRef(0);
  const appliedRef = useRef<{ path: string; id: number }>({ path: "", id: 0 });
  const failuresRef = useRef(0);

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
        failuresRef.current = 0;
        setAnswer({ path: requestPath, id: requestId, data: result, error: null });
      }
      return result;
    } catch (cause) {
      if (fresh()) {
        const message = cause instanceof Error ? cause.message : "Failed to load share data";
        failuresRef.current += 1;
        const final = isFinalShareRefusal(cause);
        // A refusal is an answer: an older read still in flight must not overturn it. Any other
        // failure is not, so an older success may still land.
        if (final) applied();
        // A failed re-read keeps the answer already shown for this path; a refusal replaces it.
        setAnswer((shown) => {
          const keep = !final && shown?.path === requestPath;
          return {
            path: requestPath,
            id: keep ? shown.id : undefined,
            data: keep ? shown.data : null,
            error: message,
            final,
          };
        });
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

  // After a failed read: try again later, and at once when the connection is back.
  const { online } = useConnectivity();
  const retrying = Boolean(shown?.error) && !shown?.final;
  useEffect(() => {
    if (!retrying || !online) return;
    const timer = setTimeout(() => void refetch(), shareReadRetryMs(failuresRef.current));
    return () => clearTimeout(timer);
  }, [retrying, online, shown, refetch]);
  const wasOnline = useRef(online);
  useEffect(() => {
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (cameBack && retrying) void refetch();
  }, [online, retrying, refetch]);

  const reading = running.path === path && running.count > 0;
  return {
    data: shown?.data ?? null,
    loading: active && (shown === null || reading),
    error: shown?.error ?? null,
    /** The server refused this path (no rights to view it): nothing to retry or fall back on. */
    refused: shown?.final === true,
    /** Goes up with each successful read shown for this path; null before the first. */
    answerId: shown?.data ? (shown.id ?? null) : null,
    refetch,
  };
}
