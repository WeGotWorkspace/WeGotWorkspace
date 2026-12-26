import { DEFAULT_PUSH_TIMING } from "../../src/lib/jmap-client/push/event-source-transport";
import { BELL_CADENCE_HEADER, parseBellCadence } from "../../src/lib/jmap-client/push/bell-cadence";
import { apiToken, OWNER } from "./live-matrix";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";

export type LiveBellTiming = {
  /** The server's `retry:` (the interval without a link). */
  retryMs: number;
  /** The announced slow class, or null when the install announces none (#2984). */
  slowClassMs: number | null;
  /**
   * The longest regular interval of a visible tab, as the app computes it: a held link (the slow
   * class, or `retry × 5/3` without one), or a user idle for a while, never below `retry`.
   */
  intervalMs: number;
};

/**
 * Reads the doorbell's pace from the running install, as the browser does: one push read, its
 * `retry:` and its `X-WGW-Bell-Cadence` (#2984). The slow class is install-wide (the traffic
 * profile), so any account will do.
 */
export async function liveBellTiming(): Promise<LiveBellTiming> {
  const token = await apiToken(OWNER);
  const res = await fetch(`${API}/api/v1/jmap/events/*/state/0`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`push read answered ${res.status}`);
  const retry = /^retry: (\d+)$/m.exec(body);
  const retryMs = retry ? Number(retry[1]) : DEFAULT_PUSH_TIMING.retryMs;
  const slowClassMs = parseBellCadence(res.headers.get(BELL_CADENCE_HEADER))?.meshMs ?? null;
  const linked =
    slowClassMs === null
      ? Math.round(retryMs * DEFAULT_PUSH_TIMING.meshLinkedFactor)
      : Math.max(retryMs, slowClassMs);
  return {
    retryMs,
    slowClassMs,
    intervalMs: Math.max(linked, DEFAULT_PUSH_TIMING.idleRetryMs, retryMs),
  };
}
