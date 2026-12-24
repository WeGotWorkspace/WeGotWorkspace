import { WGW_SIGNALING_LANE_MESSAGE, type LaneSignal } from "@/lib/traffic/request-governor";

/**
 * Page side of the signaling lane (#2419). It tells the service worker's
 * governor that a room is dialling a peer (Meet, collab, presence), or that a
 * Meet call is joining, in progress or over, so room polls and the doorbell
 * read skip the background queue for that short while.
 * A message costs no request; without a controlling worker it is a no-op.
 *
 * Repeats are throttled here: the worker's window is 5 s, so one signal every
 * 2 s keeps it open while a dial is fresh, and it closes soon after.
 */
const MIN_GAP_MS: Record<LaneSignal, number> = {
  join: 0,
  negotiating: 2_000,
  call: 10_000,
  left: 0,
};

const lastSent = new Map<LaneSignal, number>();

export function signalLane(signal: LaneSignal, now: number = Date.now()): void {
  const last = lastSent.get(signal);
  if (last !== undefined && now - last < MIN_GAP_MS[signal]) return;
  const controller =
    typeof navigator !== "undefined" ? navigator.serviceWorker?.controller : undefined;
  if (!controller) return;
  lastSent.set(signal, now);
  if (signal === "join" || signal === "left") lastSent.clear();
  try {
    controller.postMessage({ type: WGW_SIGNALING_LANE_MESSAGE, signal });
  } catch {
    // A worker that went away costs only the lane.
  }
}
