import { installUserActivity, onUserResumed, userIsIdle } from "@/lib/activity/user-activity";

/**
 * Bundles doorbell rings into pulls (#2520, live-source contract of #2525): leading and trailing
 * with a minimum gap, so a tab pulls at most once per gap whatever the number of rings, and the
 * first ring after a quiet period pulls at once. A ring only marks the source dirty; the pull
 * reads everything that changed.
 *
 * - A hidden tab pulls nothing; it stays dirty and pulls when it becomes visible.
 * - A visible tab that nobody uses (no input for two minutes) uses the longer `idleGapMs`, so the
 *   idle request budget holds in a busy office; the first input shortens it again.
 * - A pull that fails (`false` or a throw) keeps the source dirty and is retried on the next gap.
 */
export type PullCoalescerOptions = {
  /** Pulls the source; resolves `false` (or throws) when it failed. */
  pull: () => Promise<boolean | void> | boolean | void;
  /** Minimum gap between pulls while the user is active. */
  minGapMs: number;
  /** Minimum gap while the browser is idle. */
  idleGapMs: number;
  now?: () => number;
  isHidden?: () => boolean;
  isIdle?: () => boolean;
};

export type PullCoalescer = {
  /** A ring: mark dirty and pull now or at the end of the gap. */
  ring: () => void;
  /** A pull made elsewhere (mount, backup poll): counts towards the gap and clears the dirty mark. */
  noteExternalPull: () => void;
  /**
   * A pull on request (open, backup poll), single-flight with ring pulls: while one is in flight it
   * only marks dirty. `countsTowardsGap: false` (the open pull) leaves the gap alone, so a ring
   * during it pulls as soon as it ends; a hidden tab waits unless `whenHidden`. Resolves with the
   * pull's result (`false` while waiting or in flight; a failure stays dirty, retried after the gap).
   */
  pullNow: (options?: { countsTowardsGap?: boolean; whenHidden?: boolean }) => Promise<boolean>;
  dispose: () => void;
};

export function createPullCoalescer(options: PullCoalescerOptions): PullCoalescer {
  const now = options.now ?? Date.now;
  const isHidden =
    options.isHidden ?? (() => typeof document !== "undefined" && document.hidden === true);
  const isIdle = options.isIdle ?? (() => userIsIdle());
  let dirty = false;
  let running = false;
  let disposed = false;
  let lastPullAt = Number.NEGATIVE_INFINITY;
  // An open pull is waiting (hidden tab): it runs at once when visible, not after the gap.
  let uncountedPending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const schedule = () => {
    if (disposed || !dirty || running || timer !== undefined || isHidden()) return;
    const gap = isIdle() ? options.idleGapMs : options.minGapMs;
    const wait = uncountedPending ? 0 : Math.max(0, lastPullAt + gap - now());
    if (wait === 0) {
      void run();
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, wait);
  };

  const run = async (opts: { countsTowardsGap?: boolean; whenHidden?: boolean } = {}) => {
    if (disposed || !dirty || running || (isHidden() && !opts.whenHidden)) return false;
    const counts = opts.countsTowardsGap ?? !uncountedPending;
    uncountedPending = false;
    dirty = false;
    running = true;
    if (counts) lastPullAt = now();
    let ok = false;
    try {
      ok = (await options.pull()) !== false;
    } catch {
      ok = false;
    } finally {
      running = false;
    }
    if (!ok) {
      dirty = true;
      // A failed uncounted pull still starts the gap, or the retry would loop at once.
      if (!counts) lastPullAt = now();
    }
    schedule();
    return ok;
  };

  const onVisible = () => schedule();
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  let stopResume: (() => void) | undefined;
  if (typeof window !== "undefined") {
    installUserActivity();
    // The first input after idle shortens the gap: re-plan a waiting pull.
    stopResume = onUserResumed(() => {
      clearTimer();
      schedule();
    });
  }

  return {
    ring: () => {
      dirty = true;
      schedule();
    },
    noteExternalPull: () => {
      dirty = false;
      lastPullAt = now();
      clearTimer();
    },
    pullNow: async (opts = {}) => {
      if (disposed) return false;
      dirty = true;
      if (opts.countsTowardsGap === false) uncountedPending = true;
      if (running || (isHidden() && !opts.whenHidden)) {
        // Waits: the in-flight pull's end, or the tab becoming visible, schedules it.
        schedule();
        return false;
      }
      clearTimer();
      return run(opts);
    },
    dispose: () => {
      disposed = true;
      clearTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisible);
      }
      stopResume?.();
    },
  };
}
