import { startTransition, useCallback, useEffect, useState } from "react";

/** SPIKE (#2780): localStorage `wgw.spike.transitions` = "1" lands data updates after the first paint as transitions. */
const spikeTransitions =
  typeof window !== "undefined" && window.localStorage?.getItem("wgw.spike.transitions") === "1";
const later = (fn: () => void) => (spikeTransitions ? startTransition(fn) : fn());
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { guardOfflineCacheStep } from "@/lib/offline/core/offline-cache-guard";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

type HybridPhase = "loading" | "ready" | "error";

export function useHybridBootstrap<T>({
  load,
  readCache,
  cacheTimeoutMs,
}: {
  /** Optional progress paints the first chunk without waiting for the full result. */
  load: (reportProgress?: (partial: T) => void) => Promise<T>;
  readCache: () => Promise<T | null>;
  /** Upper bound for `readCache` before the live load runs. Defaults to the offline-cache guard timeout. */
  cacheTimeoutMs?: number;
}) {
  const [phase, setPhase] = useState<HybridPhase>("loading");
  /**
   * The thrown error itself, so the shell can tell a typed cause (offline before
   * the first online visit, #2100) from a load failure.
   */
  const [error, setError] = useState<Error | null>(null);
  const [data, setRawData] = useState<T | null>(null);
  /**
   * Every landed snapshot (a progress page, a cache re-read, a refresh) keeps the
   * identity of the rows that did not change, and the whole value when nothing did,
   * so a background sync page re-renders only the rows it changed (#3270).
   */
  const setData = useCallback((next: T | null | ((prev: T | null) => T | null)) => {
    setRawData((prev) => {
      const value = typeof next === "function" ? (next as (p: T | null) => T | null)(prev) : next;
      return value === null ? null : shareUnchanged(prev as T, value);
    });
  }, []);
  const [successVersion, setSuccessVersion] = useState(0);
  /** Finished snapshot. Progressive pages paint while this stays false. */
  const [complete, setComplete] = useState(false);

  const applySuccess = useCallback(
    (next: T) => {
      setData(next);
      setPhase("ready");
      setError(null);
      setSuccessVersion((v) => v + 1);
    },
    [setData],
  );

  const publishInPlace = useCallback(
    (next: T) => {
      later(() => {
        setData(next);
        setPhase("ready");
        setError(null);
      });
    },
    [setData],
  );

  const run = useCallback(() => {
    setPhase("loading");
    setError(null);
    setComplete(false);
    let painted = false;
    const reportProgress = (partial: T) => {
      if (painted) {
        publishInPlace(partial);
        return;
      }
      painted = true;
      applySuccess(partial);
    };
    void load(reportProgress)
      .then((next) => {
        if (painted) publishInPlace(next);
        else applySuccess(next);
        later(() => setComplete(true));
      })
      .catch((e: unknown) => {
        if (painted) {
          // The rest of the load failed: the partial view must not pass as complete, and
          // there may be no cache for the poll to rebuild it from. The list stays; retry reloads.
          setError(e instanceof Error ? e : new Error(String(e)));
          setPhase("error");
          return;
        }
        setData(null);
        setError(e instanceof Error ? e : new Error(String(e)));
        setPhase("error");
        setComplete(false);
      });
  }, [applySuccess, load, publishInPlace, setData]);

  useEffect(() => {
    let cancelled = false;
    // A stalled or failed cache read must not block the live load.
    void guardOfflineCacheStep(readCache(), null, cacheTimeoutMs).then((cached) => {
      if (cancelled) return;
      if (cached) {
        applySuccess(cached);
        setComplete(true);
        if (readBrowserOnline()) {
          void load()
            .then((next) => {
              if (cancelled) return;
              // Cache already mounted the workspace — do not bump successVersion
              // (that remounts *App trees keyed on it and drops optimistic UI).
              later(() => {
                setData(next);
                setPhase("ready");
                setError(null);
              });
            })
            .catch(() => undefined);
        }
        return;
      }
      run();
    });
    return () => {
      cancelled = true;
    };
  }, [applySuccess, cacheTimeoutMs, load, readCache, run, setData]);

  const patchBootstrap = useCallback(
    (updater: (prev: T | null) => T | null) => {
      later(() => setData(updater));
    },
    [setData],
  );

  return { phase, error, data, load: run, successVersion, patchBootstrap, complete };
}
