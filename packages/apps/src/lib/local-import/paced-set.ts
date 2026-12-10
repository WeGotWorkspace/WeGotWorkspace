import {
  backgroundSyncPacer,
  isRateLimitedError,
  retryAfterMsFromError,
} from "@/lib/offline/core/background-sync-pacer";

const MAX_RATE_LIMIT_RETRIES = 4;

/**
 * One batched `.../set` request through the browser-wide pacer (20/min), with the
 * 429 back-off. Every domain's batch sender goes through this: shared hosts ban
 * a single IP above ~60 requests a minute, so imports must never bypass it.
 */
export async function sendPaced<T>(
  call: () => Promise<T>,
): Promise<{ value: T; requestMs: number }> {
  for (let attempt = 0; ; attempt++) {
    await backgroundSyncPacer().acquire(undefined, "first");
    try {
      const r0 = performance.now();
      const value = await call();
      backgroundSyncPacer().reportSuccess();
      return { value, requestMs: performance.now() - r0 };
    } catch (error) {
      if (isRateLimitedError(error) && attempt < MAX_RATE_LIMIT_RETRIES) {
        backgroundSyncPacer().reportRateLimited(retryAfterMsFromError(error));
        continue;
      }
      throw error;
    }
  }
}
