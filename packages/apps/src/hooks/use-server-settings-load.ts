import { useCallback, useEffect, useRef, useState } from "react";
import { useOnReconnect } from "@/hooks/use-connectivity";
import { loadServerSettings, type ServerSettingsPhase } from "@/lib/server-settings-load";
import type { LiveSourceName } from "@/lib/live/sources";
import { useLivePull } from "@/lib/live/use-live-pull";

/**
 * Reads a server-side settings resource for a pane or dialog: once on mount, then again when the
 * connection returns, the window comes back to front, or (with `savedTopic`) another tab saved.
 * Those re-reads are quiet: a ready view refreshes in place and is skipped while `isDirty` says
 * the user has unsaved edits or an action in flight. A newer read wins over an older one.
 * A resource with a push type (`liveSource`) also re-reads when another device changed it.
 */
export function useServerSettingsLoad<T>({
  read,
  apply,
  isDirty,
  isOffline,
  savedTopic,
  liveSource,
}: {
  read: () => Promise<T>;
  /** Called with every value read; the hook sets the phase to ready after it. */
  apply: (value: T) => void;
  isDirty: () => boolean;
  isOffline: (error: unknown) => boolean;
  /** A cross-tab topic another tab publishes to after it saved. */
  savedTopic?: { subscribe: (listener: () => void) => () => void };
  /** The live source whose ring means "changed elsewhere, read again" (#3228). */
  liveSource?: LiveSourceName;
}): {
  phase: ServerSettingsPhase;
  setPhase: (phase: ServerSettingsPhase) => void;
  /** Bump before a write, so a read that answers late does not overwrite what the write returns. */
  requestRef: { current: number };
  retry: () => void;
} {
  const [phase, setPhase] = useState<ServerSettingsPhase>("loading");
  const requestRef = useRef(0);
  const options = useRef({ read, apply, isDirty, isOffline });
  options.current = { read, apply, isDirty, isOffline };

  const load = useCallback(
    (quiet: boolean) =>
      loadServerSettings({
        quiet,
        requestRef,
        read: () => options.current.read(),
        isDirty: () => options.current.isDirty(),
        isOffline: (error) => options.current.isOffline(error),
        setPhase,
        apply: (value) => {
          options.current.apply(value);
          setPhase("ready");
        },
      }),
    [],
  );

  useEffect(() => {
    void load(false);
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const refresh = useCallback(() => {
    if (phaseRef.current === "ready") {
      if (!options.current.isDirty()) void load(true);
    } else if (phaseRef.current !== "loading") {
      void load(false);
    }
  }, [load]);

  useOnReconnect(refresh);

  // A hook is always called: without a liveSource the name is only a placeholder and the pull is off.
  useLivePull(liveSource ?? "CalendarSettings", () => refresh(), {
    enabled: liveSource !== undefined,
  });

  // Re-read when another tab saved, or when this one comes back to front.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const unsubscribe = savedTopic?.subscribe(refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      unsubscribe?.();
    };
  }, [refresh, savedTopic]);

  return { phase, setPhase, requestRef, retry: () => void load(false) };
}
