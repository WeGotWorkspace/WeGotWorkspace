import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";

/** Load state of a settings section that reads its values from the server. */
export type ServerSettingsPhase = "loading" | "offline" | "error" | "ready";

/**
 * One read of a server-side settings section. `quiet` refreshes a ready section in place: it
 * never shows loading or errors and never drops unsaved edits. A newer request (counted in
 * `requestRef`) wins over an older one that answers late. Resolves false when the read could not
 * be made or failed, so a push-driven re-read can ask for the ring again.
 */
export async function loadServerSettings<T>({
  quiet,
  requestRef,
  read,
  isDirty,
  isOffline,
  setPhase,
  apply,
}: {
  quiet: boolean;
  requestRef: { current: number };
  read: () => Promise<T>;
  isDirty: () => boolean;
  isOffline: (error: unknown) => boolean;
  setPhase: (phase: ServerSettingsPhase) => void;
  apply: (value: T) => void;
}): Promise<boolean> {
  const request = ++requestRef.current;
  if (!getConnectivitySnapshot()) {
    if (!quiet) setPhase("offline");
    return false;
  }
  if (!quiet) setPhase("loading");
  try {
    const next = await read();
    // A newer read (or unsaved edits) owns the result now: this one did not fail, and the newer
    // read reports its own outcome, so a superseded read answers true.
    if (request !== requestRef.current || (quiet && isDirty())) return true;
    apply(next);
    return true;
  } catch (error) {
    if (request === requestRef.current && !quiet) setPhase(isOffline(error) ? "offline" : "error");
    return false;
  }
}
