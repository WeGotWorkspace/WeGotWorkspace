import { useEffect, useMemo } from "react";
import { useJmapPushConnected, type JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import { randomSpreadMs } from "@/lib/traffic/jitter";
import { recordBackupPollRunning, recordTierEvent } from "@/lib/jmap-client/push/tier-counters";

/** What a backup poll drives: a JMAP inbound adapter, or `intervalPollTarget`. */
export type BackupPollTarget = {
  startPolling: (intervalMs: number) => void;
  stopPolling: () => void;
};

/**
 * The one backup poll of every inbound sync (#2296). The push stream is the
 * doorbell; the poll only covers the time it is not healthy, so it runs while
 * push is down and stops while push works. Backup resumes within one interval
 * after push stops in a visible tab. `target` is null until the sync has
 * something to poll. Push turns unhealthy in every tab at once, so a hidden
 * tab delays its start by a random part of one interval (its first poll comes
 * between one and two intervals after push stops): five tabs do not poll in
 * the same second (#2284). A visible tab keeps the plain schedule.
 */
export function usePushBackupPoll(
  target: BackupPollTarget | null,
  intervalMs: number,
  hub: JmapPushHubLike | null = defaultJmapPushHub(),
): void {
  const healthy = useJmapPushConnected(hub);
  useEffect(() => {
    if (!target || healthy) return;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    const wait = hidden ? randomSpreadMs(intervalMs) : 0;
    if (wait <= 0) {
      target.startPolling(intervalMs);
      return () => target.stopPolling();
    }
    const start = setTimeout(() => target.startPolling(intervalMs), wait);
    return () => {
      clearTimeout(start);
      target.stopPolling();
    };
  }, [healthy, intervalMs, target]);
}

/** A poll target for a sync that is not an adapter: runs `tick` on an interval. */
export function useIntervalPollTarget(tick: (() => void) | null): BackupPollTarget | null {
  return useMemo(() => {
    if (!tick) return null;
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
      startPolling: (intervalMs) => {
        if (timer !== undefined) clearInterval(timer);
        else recordBackupPollRunning(1);
        timer = setInterval(() => {
          recordTierEvent("backupPollTick");
          tick();
        }, intervalMs);
      },
      stopPolling: () => {
        if (timer === undefined) return;
        clearInterval(timer);
        timer = undefined;
        recordBackupPollRunning(-1);
      },
    };
  }, [tick]);
}
