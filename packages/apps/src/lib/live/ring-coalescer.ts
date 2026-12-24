/**
 * Folds rings into pulls (#2586): the first ring after a quiet period pulls at
 * once (leading edge); rings inside the gap, or while a pull runs, cause one
 * more pull when the gap ends (trailing edge); a pull that did not finish
 * stays dirty and runs again on the next gap. A hidden tab only marks dirty
 * and pulls once it is visible again. `dispose()` cancels the pending timer
 * and the visibility listener. `minGapMs` 0 passes every ring straight through
 * (the hub already folds rings that arrive while a listener runs).
 */
export type RingCoalescer = {
  ring: () => Promise<boolean | void>;
  dispose: () => void;
};

const tabHidden = (): boolean =>
  typeof document !== "undefined" && document.visibilityState !== "visible";

export function createRingCoalescer(
  pull: () => Promise<boolean | void>,
  minGapMs: number,
  now: () => number = Date.now,
  isHidden: () => boolean = tabHidden,
): RingCoalescer {
  if (minGapMs <= 0) return { ring: pull, dispose: () => undefined };
  let lastPullAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let inFlight = false;
  let disposed = false;

  const run = async (): Promise<boolean | void> => {
    lastPullAt = now();
    dirty = false;
    inFlight = true;
    try {
      const result = await pull();
      if (result === false) dirty = true;
      return result;
    } catch (error) {
      dirty = true;
      throw error;
    } finally {
      inFlight = false;
      if (dirty) schedule();
    }
  };

  const schedule = () => {
    if (disposed || timer !== undefined) return;
    const wait = Math.max(0, lastPullAt + minGapMs - now());
    timer = setTimeout(() => {
      timer = undefined;
      // Hidden: the visibility listener schedules again. Running: `run` does.
      if (disposed || inFlight || isHidden()) return;
      void run().catch(() => undefined);
    }, wait);
  };

  const onVisibility = () => {
    if (!isHidden() && dirty && !inFlight) schedule();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);

  return {
    ring: async () => {
      if (disposed) return false;
      if (inFlight || isHidden()) {
        dirty = true;
        return true;
      }
      if (now() - lastPullAt >= minGapMs && timer === undefined) return run();
      dirty = true;
      schedule();
      return true;
    },
    dispose: () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    },
  };
}
