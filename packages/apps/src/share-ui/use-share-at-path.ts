import { useCallback, useEffect, useRef, useState } from "react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { useLivePull } from "@/lib/live/use-live-pull";

type UseShareAtPathArgs = {
  path: string;
  operations: DriveShareOperations;
  enabled?: boolean;
};

export function useShareAtPath({ path, operations, enabled = true }: UseShareAtPathArgs) {
  const [data, setData] = useState<DriveShareAtPath | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const refetch = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await operations.getAtPath(path);
      if (requestId !== requestIdRef.current) return result;
      setData(result);
      return result;
    } catch (cause) {
      if (requestId !== requestIdRef.current) return null;
      const message = cause instanceof Error ? cause.message : "Failed to load share data";
      setError(message);
      return null;
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [operations, path]);

  useEffect(() => {
    if (!enabled || !path.trim()) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    void refetch();
  }, [enabled, path, refetch]);

  // A share changed in another tab or by someone else: read the dialog again (#3223).
  useLivePull(
    "FileShares",
    async () => {
      await refetch();
    },
    { enabled: enabled && path.trim() !== "", scope: path },
  );

  return {
    data,
    loading,
    error,
    refetch,
  };
}
