import { useCallback, useEffect, useRef, useState } from "react";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";
import { useJmapStateChange } from "@/lib/api/wgw/use-jmap-state-change";

/** The backup poll interval while push is down: the same pace the apps' own syncs use. */
export const PUSH_REFRESHED_BACKUP_MS = 60_000;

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
  load: () => Promise<T>,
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
  const again = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async (): Promise<boolean> => {
    if (running.current) {
      again.current = true;
      return true;
    }
    running.current = true;
    let ok = true;
    try {
      do {
        again.current = false;
        try {
          const next = await loadRef.current();
          if (alive.current) setData(next);
        } catch {
          // Keep the last answer; the server sends the type again.
          ok = false;
        }
      } while (again.current && alive.current);
    } finally {
      running.current = false;
      if (alive.current) setLoading(false);
    }
    return ok;
  }, []);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  useJmapStateChange(enabled ? pushTypes : [], () => reload());

  const tick = useCallback(() => void reload(), [reload]);
  usePushBackupPoll(useIntervalPollTarget(enabled ? tick : null), backupMs);

  return { data, loading, reload };
}
