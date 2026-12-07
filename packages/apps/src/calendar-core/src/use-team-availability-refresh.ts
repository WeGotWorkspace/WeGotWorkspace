import { useCallback, useEffect, useRef, useState } from "react";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import { useJmapPushConnected, type JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { useCoalescedDoorbell } from "@/lib/live/use-coalesced-doorbell";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";

/**
 * Availability does not need the 10-second calendar poll (`calendar-refresh.ts`). This is the backup
 * poll while push is unhealthy and the minimum gap between pulls after a doorbell ring (#2520).
 */
export const TEAM_AVAILABILITY_TICK_MS = 60_000;

/** The same gap while the browser is idle (no input for 2 minutes): a quiet office stays quiet. */
export const TEAM_AVAILABILITY_IDLE_GAP_MS = 300_000;

/** The one push type that rings when a colleague's availability may have changed. */
const TEAM_AVAILABILITY_PUSH_TYPES = ["TeamAvailability"] as const;

/**
 * When Calendar re-reads colleagues' availability (#2520): once on mount, once per ring of the
 * `TeamAvailability` doorbell (coalesced: at most one pull per gap, a longer gap while idle),
 * and on the 60-second timer only while push is unhealthy or the server does not name the type
 * (an older server never rings it). The doorbell is subscribed only while someone is ticked.
 * `pull` resolves false when it failed, which keeps a ring pending for the next gap.
 */
export function useTeamAvailabilityRefresh({
  live,
  ticked,
  pull,
  source,
  tickMs = TEAM_AVAILABILITY_TICK_MS,
  pushHub = defaultJmapPushHub(),
}: {
  /** The source works and the browser is online. */
  live: boolean;
  /** At least one colleague is ticked on this device. */
  ticked: boolean;
  pull: () => Promise<boolean>;
  /** Asked after each pull whether the server rings the type (known once the session is). */
  source?: { pushServed?: () => boolean; pushKnown?: () => boolean } | null;
  tickMs?: number;
  pushHub?: JmapPushHubLike | null;
}): void {
  // What the session says about the type: "unknown" until a connected session was read. A tab that
  // loads hidden stays unknown (its open pull waits), and keeps the real hub, so a healthy push
  // keeps its timer off; only a connected session without the flag ("old") drops the hub.
  const [learned, setLearned] = useState<"unknown" | "served" | "old">("unknown");
  const pushServed = learned === "served";
  const latest = useRef({ pull, source });
  latest.current = { pull, source };
  const learn = useCallback(() => {
    const current = latest.current.source;
    if (!current) return setLearned("old");
    if (current.pushKnown && !current.pushKnown()) return;
    setLearned(current.pushServed?.() ? "served" : "old");
  }, []);
  useEffect(learn, [learn, source]);
  // Every pull goes through the coalescer, one at a time: a ring during an open or timer pull
  // waits for it, so an older read never lands over a newer one.
  const runPull = useCallback(async () => {
    const ok = await latest.current.pull();
    learn();
    return ok;
  }, [learn]);
  const coalescer = useCoalescedDoorbell({
    types: TEAM_AVAILABILITY_PUSH_TYPES,
    enabled: live && pushServed && ticked,
    pull: runPull,
    minGapMs: tickMs,
    idleGapMs: TEAM_AVAILABILITY_IDLE_GAP_MS,
    hub: pushHub,
  });

  // The open pull is a one-off per open, so it does not hold back the first ring; a hidden tab
  // waits and pulls when it becomes visible; a failed one is retried after the gap. A new `pull`
  // (another source or viewer) reads again, as the old tick effect did.
  useEffect(() => {
    if (live) void coalescer.pullNow({ countsTowardsGap: false });
  }, [live, pull, coalescer]);

  // Every other pull counts towards the gap, so rings never add to a timer pull that just ran.
  const pullNow = useCallback(() => coalescer.pullNow({ whenHidden: true }), [coalescer]);

  const pollTick = useCallback(() => void pullNow(), [pullNow]);
  usePushBackupPoll(
    useIntervalPollTarget(live ? pollTick : null),
    tickMs,
    learned === "old" ? null : pushHub,
  );
  // Push just broke: a visible tab pulls at once, then the timer takes over.
  const pushHealthy = useJmapPushConnected(learned === "old" ? null : pushHub);
  const wasHealthy = useRef(pushHealthy);
  useEffect(() => {
    const was = wasHealthy.current;
    wasHealthy.current = pushHealthy;
    if (!was || pushHealthy || !live) return;
    if (typeof document !== "undefined" && document.hidden) return;
    void pullNow();
  }, [live, pullNow, pushHealthy]);
}
