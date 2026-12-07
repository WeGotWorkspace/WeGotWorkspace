/**
 * Folds rings into pulls (#2586): the first ring after a quiet period pulls at
 * once (leading edge); rings inside the gap cause one more pull when the gap
 * ends (trailing edge); a pull that did not finish stays dirty and runs again
 * on the next gap. `minGapMs` 0 passes every ring straight through (the hub
 * already folds rings that arrive while a listener runs).
 */
export function createRingCoalescer(
  pull: () => Promise<boolean>,
  minGapMs: number,
  now: () => number = Date.now,
): () => Promise<boolean> {
  if (minGapMs <= 0) return pull;
  let lastPullAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  const run = async (): Promise<boolean> => {
    lastPullAt = now();
    dirty = false;
    try {
      const ok = await pull();
      if (!ok) dirty = true;
      return ok;
    } catch (error) {
      dirty = true;
      throw error;
    } finally {
      if (dirty) schedule();
    }
  };

  const schedule = () => {
    if (timer !== undefined) return;
    const wait = Math.max(0, lastPullAt + minGapMs - now());
    timer = setTimeout(() => {
      timer = undefined;
      void run().catch(() => undefined);
    }, wait);
  };

  return async () => {
    if (now() - lastPullAt >= minGapMs && timer === undefined) return run();
    dirty = true;
    schedule();
    return true;
  };
}
