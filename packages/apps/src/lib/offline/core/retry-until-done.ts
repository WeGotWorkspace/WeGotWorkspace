import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";

/** A pass that did not finish runs again after this, doubling up to the max. */
export const RETRY_UNTIL_DONE_BASE_MS = 2_000;
export const RETRY_UNTIL_DONE_MAX_MS = 60_000;

export type RetryUntilDoneOptions = {
  /** One pass. A throw counts as unfinished, like `done()` answering false. */
  run: () => Promise<unknown>;
  /** True once nothing is left to do; checked after every pass. */
  done: () => Promise<boolean>;
  signal: AbortSignal;
  /** False once a newer trigger owns the retries. */
  isCurrent?: () => boolean;
  baseMs?: number;
  maxMs?: number;
};

export type RetryUntilDone = {
  /**
   * Try again now (a push rang, the person opened the screen), unless a pass
   * runs: then one more pass follows it. Nudges closer together than the base
   * delay share one pass. Once done, a nudge only asks `done()` again and
   * starts over when work came back. Does nothing once stopped.
   */
  nudge: () => void;
  /** Cancels the pending retry. */
  cancel: () => void;
};

/**
 * Runs `run` now and again with a backoff while `done()` says work is left and
 * the browser is online, so a first sync that failed or was cut off does not
 * wait for a reload. This is a retry, not a poll: it stops for good once done.
 * Offline it stops too; the reconnect flush starts a new one.
 */
export function retryUntilDone(options: RetryUntilDoneOptions): RetryUntilDone {
  const baseMs = options.baseMs ?? RETRY_UNTIL_DONE_BASE_MS;
  const maxMs = options.maxMs ?? RETRY_UNTIL_DONE_MAX_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let running = false;
  let again = false;
  let finished = false;
  let lastStart = 0;
  const stopped = () =>
    finished || options.signal.aborted || (options.isCurrent ? !options.isCurrent() : false);

  const scheduleRetry = async () => {
    if (stopped() || !getConnectivitySnapshot()) return;
    const isDone = await options.done().catch(() => false);
    // A nudge started a pass while done() was pending; that pass schedules its own retry.
    if (running) return;
    if (isDone) {
      finished = true;
      return;
    }
    if (stopped()) return;
    const delay = Math.min(baseMs * 2 ** attempt, maxMs);
    attempt += 1;
    clearTimeout(timer);
    timer = setTimeout(() => pass(), delay);
  };

  /** The first pass always runs; retries and nudges only while not stopped. */
  const pass = (first = false) => {
    if (!first && stopped()) return;
    if (running) {
      again = true;
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    running = true;
    lastStart = Date.now();
    void options
      .run()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          pass();
          return;
        }
        void scheduleRetry();
      });
  };

  pass(true);

  return {
    nudge: () => {
      if (stopped() && !finished) return;
      if (running) {
        again = true;
        return;
      }
      // A burst of pushes shares one pass; the backoff timer stays as it is.
      if (Date.now() - lastStart < baseMs) return;
      if (!finished) {
        pass();
        return;
      }
      // Done before: only a new gap (a later pass that failed) starts it again.
      void options
        .done()
        .catch(() => false)
        .then((isDone) => {
          if (isDone || !finished || running) return;
          finished = false;
          attempt = 0;
          if (!stopped()) pass();
        });
    },
    cancel: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
