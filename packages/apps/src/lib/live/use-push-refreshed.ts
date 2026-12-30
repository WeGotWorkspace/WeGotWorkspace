import { useCallback, useEffect, useRef, useState } from "react";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";
import { useJmapStateChange } from "@/lib/api/wgw/use-jmap-state-change";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

/** The backup poll interval while push is down: the same pace the apps' own syncs use. */
export const PUSH_REFRESHED_BACKUP_MS = 60_000;

/** What a load is told: `backup` is true for a backup-poll tick (it takes its turn in the traffic budget). */
export type PushRefreshedLoad = { backup: boolean };

export type PushRefreshed<T> = {
  /** `undefined` until the first load answered; a failed reload keeps the last answer. */
  data: T | undefined;
  /** True until the first load settled, answer or failure. */
  loading: boolean;
  /** Loads again now (after a write the doorbell would only report a moment later). */
  reload: () => Promise<boolean>;
};

/**
 * A read that follows the doorbell (#2525): loaded once, loaded again when the
 * server rings one of `pushTypes`, and polled only while push is not healthy
 * (`usePushBackupPoll`). A screen that only shows what other apps own (the
 * dashboard) declares its sources with this hook and adds no poll of its own.
 * Pushes that arrive during a load collapse into one reload after it.
 */
export function usePushRefreshed<T>(
  load: (ctx: PushRefreshedLoad) => Promise<T>,
  pushTypes: readonly string[],
  options: { enabled?: boolean; backupMs?: number } = {},
): PushRefreshed<T> {
  const { enabled = true, backupMs = PUSH_REFRESHED_BACKUP_MS } = options;
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(enabled);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  const running = useRef(false);
  const backupTick = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const inflight = useRef<Promise<boolean> | null>(null);

  const run = useCallback(async (): Promise<boolean> => {
    let ok = true;
    try {
      do {
        again.current = false;
        try {
          const backup = backupTick.current;
          backupTick.current = false;
          const next = await loadRef.current({ backup });
          // An answer equal to the last one keeps its identity: no render (#3270).
          if (alive.current) setData((prev) => shareUnchanged(prev, next));
        } catch {
          // Keep the last answer; the server sends the type again.
          ok = false;
        }
      } while (again.current && alive.current);
    } finally {
      running.current = false;
      inflight.current = null;
      if (alive.current) setLoading(false);
    }
    return ok;
  }, []);

  // A reload asked for during a load shares that load's promise, so the push hub confirms the
  // state only after the last attempt's real outcome is known.
  const reload = useCallback((): Promise<boolean> => {
    if (running.current && inflight.current) {
      again.current = true;
      return inflight.current;
    }
    running.current = true;
    inflight.current = run();
    return inflight.current;
  }, [run]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  useJmapStateChange(enabled ? pushTypes : [], () => reload());

  const tick = useCallback(() => {
    backupTick.current = true;
    void reload();
  }, [reload]);
  usePushBackupPoll(useIntervalPollTarget(enabled ? tick : null), backupMs);

  return { data, loading, reload };
}
