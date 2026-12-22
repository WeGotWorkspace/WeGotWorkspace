import { useEffect, useMemo } from "react";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import { type JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { LIVE_SOURCES } from "@/lib/live/sources";
import { useLivePull } from "@/lib/live/use-live-pull";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";

/** The push type whose state moves when a comment in a thread this user can read changes (#2581). */
export const THREAD_PUSH_TYPE = "ThreadEntry";

/** Backup poll while push is down. */
export const THREAD_POLL_MS = 15_000;

/**
 * Minimum gap between two pulls caused by rings. `ThreadEntry` rings on every comment, reply,
 * edit and reaction in any readable scope. A pull (`/changes`) is in the worker governor's
 * background class (#2291), shared with the room polls, so it can wait for a token while the
 * browser's rooms poll hard; the gap is this hook's own brake (#2525, section 2.1). The first
 * ring after a quiet period pulls at once; rings during the gap fold into one more pull when it
 * ends.
 */
export const THREAD_PULL_GAP_MS = LIVE_SOURCES.ThreadEntry.coalesce.minGapMs;

/**
 * Keeps an open thread fresh without asking on a timer while push works: a `ThreadEntry` ring
 * pulls the thread's `/changes` once (coalesced), and the 15 s backup poll runs only while push
 * is down. A hidden tab pulls nothing on a ring; when the tab comes back, both the coalescer and
 * the visibility handler below pull (two pulls, which the caller's `pull` must tolerate).
 * `pushHub` null (mock data) leaves no poll and no ring.
 */
export function useThreadLive(
  pull: () => Promise<boolean | void>,
  subjectKey: string,
  pushHub: JmapPushHubLike | null = defaultJmapPushHub(),
): void {
  const tick = useMemo(() => {
    void subjectKey; // A new subject re-arms the poll.
    return () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void pull();
    };
  }, [pull, subjectKey]);
  usePushBackupPoll(useIntervalPollTarget(tick), THREAD_POLL_MS, pushHub);

  // On focus and when the tab becomes visible again.
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [tick]);

  // The coalescer holds a hidden tab back and pulls once it is visible again.
  useLivePull(
    "ThreadEntry",
    async () => {
      try {
        return (await pull()) !== false;
      } catch {
        return false;
      }
    },
    { hub: pushHub, scope: subjectKey },
  );
}
