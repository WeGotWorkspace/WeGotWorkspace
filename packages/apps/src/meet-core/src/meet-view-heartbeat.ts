import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";
import { meetViewHintStale, type MeetViewHints } from "@/meet-core/src/meet-send-encoding";

/**
 * Every `VIEW_HINT_TUNING.settleTickMs` the view registry ticks: each open
 * link hears its current view once per `refreshMs`, every tick while the
 * call settles (a lost frame or a missed visibility event heals). As a
 * sender, `onStale` runs once a heard "not shown" goes stale, so that link
 * gets the small rung instead of staying paused on a hint nobody repeats.
 * Returns the stop function.
 */
export function startMeetViewHeartbeat(input: {
  tick: () => void;
  hints: MeetViewHints;
  onStale: () => void;
}): () => void {
  const staleSeen = new Set<string>();
  const timer = setInterval(() => {
    input.tick();
    const now = Date.now();
    let changed = false;
    for (const [remoteId, stored] of input.hints) {
      const stale = meetViewHintStale(stored, now);
      if (stale === staleSeen.has(remoteId)) continue;
      if (stale) staleSeen.add(remoteId);
      else staleSeen.delete(remoteId);
      changed ||= stale;
    }
    for (const remoteId of staleSeen) if (!input.hints.has(remoteId)) staleSeen.delete(remoteId);
    if (changed) input.onStale();
  }, VIEW_HINT_TUNING.settleTickMs);
  return () => clearInterval(timer);
}
