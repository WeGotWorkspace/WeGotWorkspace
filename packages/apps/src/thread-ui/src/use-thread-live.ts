import { useEffect, useMemo } from "react";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import { useJmapStateChange, type JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";

/** The push type whose state moves when a comment in a thread this user can read changes (#2581). */
export const THREAD_PUSH_TYPE = "ThreadEntry";

/** Backup poll while push is down. */
export const THREAD_POLL_MS = 15_000;

/**
 * Minimum gap between two pulls caused by rings. `ThreadEntry` rings on every comment, reply,
 * edit and reaction in any readable scope, and a pull is a JMAP-class request the governor does
 * not delay, so the gap is the only brake (#2525, section 2.1). The first ring after a quiet
 * period pulls at once; rings during the gap fold into one more pull when it ends.
 */
export const THREAD_PULL_GAP_MS = 2_000;

const THREAD_TYPES: readonly string[] = [THREAD_PUSH_TYPE];

/**
 * Keeps an open thread fresh without asking on a timer while push works: a `ThreadEntry` ring
 * pulls the thread's `/changes` once (coalesced), and the 15 s backup poll runs only while push
 * is down. A hidden tab pulls nothing on a ring; the caller's visibility handler pulls when the
 * tab comes back. `pushHub` null (mock data) leaves no poll and no ring.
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

  useJmapStateChange(
    THREAD_TYPES,
    async () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return true;
      try {
        if ((await pull()) === false) return false;
      } catch {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, THREAD_PULL_GAP_MS));
      return true;
    },
    pushHub,
  );
}
