import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { mergePendingApplyPoll } from "@/admin-core/src/admin-settings-form-utils";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import type { JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import { useLivePull } from "@/lib/live/use-live-pull";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";
import type {
  AdminAPIOperations,
  AdminSearchReindexState,
  AdminUpdateProgress,
  AdminUpdateState,
} from "@/lib/models/admin-types";

/** Backup poll while push is down and an update or a reindex runs. */
export const ADMIN_JOB_RUNNING_POLL_MS = 2_000;
/** Backup poll while push is down and nothing runs: notices a job started elsewhere. */
export const ADMIN_JOB_IDLE_POLL_MS = 60_000;

type UseAdminJobsLiveArgs = {
  operations?: Pick<
    AdminAPIOperations,
    "refreshJobProgress" | "refreshUpdateState" | "refreshBackups"
  >;
  updatesInProgress: boolean;
  searchInProgress: boolean;
  setUpdates: Dispatch<SetStateAction<AdminUpdateState>>;
  setSearchReindex: Dispatch<SetStateAction<AdminSearchReindexState>>;
  applyRequestPendingRef: MutableRefObject<boolean>;
  /** Test seam; the default is this tab's push hub (null with mock data: the poll stays). */
  hub?: JmapPushHubLike | null;
};

function mergeProgress(
  prev: AdminUpdateState,
  next: AdminUpdateProgress,
  applyPending: boolean,
): AdminUpdateState {
  if (applyPending && !next.inProgress) return mergePendingApplyPoll(prev, next);
  return { ...prev, ...next };
}

/**
 * Keeps the update and search-reindex progress fresh without a timer while push works (#3231):
 * an `AdminJob` ring reads the cheap job progress, and when an update ends, the full update
 * state (version, checks, backups, result) once. An `AdminBackup` ring re-reads the backups.
 * The backup poll runs only while push is down: every 2 s while a job runs, once a minute
 * otherwise, never in a hidden tab.
 */
export function useAdminJobsLive({
  operations,
  updatesInProgress,
  searchInProgress,
  setUpdates,
  setSearchReindex,
  applyRequestPendingRef,
  hub,
}: UseAdminJobsLiveArgs): void {
  const refreshJobs = operations?.refreshJobProgress;
  const refreshState = operations?.refreshUpdateState;
  const refreshBackups = operations?.refreshBackups;
  const runningRef = useRef(updatesInProgress);
  useEffect(() => {
    runningRef.current = updatesInProgress;
  }, [updatesInProgress]);

  const pullJobs = useCallback(async (): Promise<boolean> => {
    if (!refreshJobs) return true;
    try {
      const { update, searchReindex } = await refreshJobs();
      setSearchReindex(searchReindex);
      const applyPending = applyRequestPendingRef.current;
      if (runningRef.current && !update.inProgress && !applyPending && refreshState) {
        // The run ended: one full read picks up the new version, result and backups.
        runningRef.current = false;
        setUpdates(await refreshState());
        return true;
      }
      setUpdates((prev) => mergeProgress(prev, update, applyPending));
      return true;
    } catch {
      // Keep showing the last progress; the server sends the type again.
      return false;
    }
  }, [applyRequestPendingRef, refreshJobs, refreshState, setSearchReindex, setUpdates]);

  const pullBackups = useCallback(async (): Promise<boolean> => {
    if (!refreshBackups) return true;
    try {
      const backups = await refreshBackups();
      setUpdates((prev) => ({ ...prev, backups }));
      return true;
    } catch {
      return false;
    }
  }, [refreshBackups, setUpdates]);

  const pushHub = hub === undefined ? defaultJmapPushHub() : hub;
  useLivePull("AdminJobs", pullJobs, { enabled: Boolean(refreshJobs), hub: pushHub });
  useLivePull("AdminBackups", pullBackups, { enabled: Boolean(refreshBackups), hub: pushHub });

  const tick = useMemo(() => {
    if (!refreshJobs) return null;
    return () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void pullJobs();
      }
    };
  }, [pullJobs, refreshJobs]);
  const running = updatesInProgress || searchInProgress;
  usePushBackupPoll(
    useIntervalPollTarget(tick),
    running ? ADMIN_JOB_RUNNING_POLL_MS : ADMIN_JOB_IDLE_POLL_MS,
    pushHub,
  );
}
