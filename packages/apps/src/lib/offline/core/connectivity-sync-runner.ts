import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  isCrossTabLockTimeout,
  withCrossTabLock,
  withCrossTabLockIfFree,
} from "@/lib/offline/core/cross-tab-lock";
import {
  isRetryableOutboxRow,
  listOutboxMutationsForDomain,
} from "@/lib/offline/core/outbox-store";

/** Waits before trying again after a busy or failing server; then a person retries. */
const RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 300_000];

/** How long a flush waits for another tab's flush before it tries again later. */
const LOCK_MAX_WAIT_MS = 30_000;
const LOCK_BUSY_RETRY_MS = 5_000;

type FlushTask<T> = () => Promise<T>;

/**
 * The outbox of one domain for one account lives in one IndexedDB shared by
 * all tabs. Every flush of it runs under this lock, so two tabs coming back
 * online never send the same queued write twice.
 */
export function withOutboxLock<T>(
  domain: string,
  username: string,
  task: () => Promise<T>,
  options?: { maxWaitMs?: number },
): Promise<T> {
  return withCrossTabLock(outboxLockName(domain, username), task, options);
}

/** Like `withOutboxLock`, but returns undefined at once when another holder has it. */
export function withOutboxLockIfFree<T>(
  domain: string,
  username: string,
  task: () => Promise<T>,
): Promise<T | undefined> {
  return withCrossTabLockIfFree(outboxLockName(domain, username), task);
}

export function outboxLockName(domain: string, username: string): string {
  return `wgw-outbox:${domain}:${username}`;
}

export function inboundLockName(domain: string, username: string): string {
  return `wgw-inbound:${domain}:${username}`;
}

/**
 * Holds the pull lock of one domain and account from reading a sync token to writing
 * it. A domain wipe takes the same lock, so it never clears rows under a pull that
 * would then store a token for a cache it no longer matches. Pulls hold it shared, so
 * they still run side by side; only the wipe takes it exclusively. Not re-entrant: wrap
 * only the outermost pull, never a function another wrapped pull calls.
 */
export function withInboundSyncLock<T>(
  domain: string,
  username: string,
  task: () => Promise<T>,
): Promise<T> {
  return withCrossTabLock(inboundLockName(domain, username), task, { mode: "shared" });
}

/** Serializes flush attempts so a single in-flight sync never overlaps itself. */
export class ConnectivitySyncRunner<T = void> {
  private inFlight: Promise<T | undefined> | undefined;
  private next: Promise<T | undefined> | undefined;
  private readonly settledListeners = new Set<(result: T | undefined) => void>();

  constructor(private readonly flushTask: FlushTask<T>) {}

  /**
   * Calls `listener` with the result of every flush run that ends, whoever
   * started it. A caller that joined a run sees that run once here, not twice.
   */
  onSettled(listener: (result: T | undefined) => void): () => void {
    this.settledListeners.add(listener);
    return () => {
      this.settledListeners.delete(listener);
    };
  }

  /** Starts a flush, or joins the one that runs. */
  flush(): Promise<T | undefined> {
    return this.inFlight ?? this.start();
  }

  /**
   * Flushes a row just queued. A flush that runs listed its rows already, so
   * this one starts once it ends: a write that raced the reconnect would
   * otherwise wait for the next reconnect (#2104). Several such asks share
   * that one extra run.
   */
  flushAfterWrite(): Promise<T | undefined> {
    if (!this.inFlight) return this.start();
    this.next ??= this.inFlight.then(() => {
      this.next = undefined;
      return this.flush();
    });
    return this.next;
  }

  private start(): Promise<T | undefined> {
    const run: Promise<T | undefined> = this.flushTask()
      .catch(() => undefined)
      .then((result) => {
        for (const listener of this.settledListeners) {
          try {
            listener(result);
          } catch {
            // A listener's own failure must not fail the flush for its callers.
          }
        }
        return result;
      })
      .finally(() => {
        if (this.inFlight === run) this.inFlight = undefined;
      });
    this.inFlight = run;
    return run;
  }
}

/**
 * Per-account registry of {@link ConnectivitySyncRunner} instances for one
 * domain. In-tab, a runner single-flights; across tabs, the outbox lock does.
 *
 * A row that failed for a passing reason (429, 5xx) is tried again by itself:
 * online, nothing else would start the next flush. Conflicts, 403 and 404 wait
 * for a person.
 */
export class ConnectivitySyncRunnerRegistry<T = void> {
  private readonly runners = new Map<string, ConnectivitySyncRunner<T>>();

  constructor(private readonly domain: string) {}

  getOrCreate(username: string, flushTask: FlushTask<T>): ConnectivitySyncRunner<T> {
    const existing = this.runners.get(username);
    if (existing) return existing;
    // The ladder counts only flushes its own timer started; any other flush
    // (Retry, reconnect, a new write) starts it again from the first step.
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let timerFired = false;
    const retryIfStillFailing = async (startedByTimer: boolean) => {
      clearTimeout(retryTimer);
      if (!startedByTimer) attempt = 0;
      const rows = await listOutboxMutationsForDomain(username, this.domain);
      if (!rows.some(isRetryableOutboxRow)) {
        attempt = 0;
        return;
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !readBrowserOnline()) return;
      attempt += 1;
      retryTimer = setTimeout(() => {
        // The flush reads this flag synchronously when it starts; when a flush
        // is already running, it is cleared so a later Retry is not mistaken
        // for this timer.
        timerFired = true;
        void runner.flush();
        timerFired = false;
      }, delay);
    };
    const runner: ConnectivitySyncRunner<T> = new ConnectivitySyncRunner(async () => {
      const startedByTimer = timerFired;
      timerFired = false;
      try {
        const result = await withCrossTabLock(outboxLockName(this.domain, username), flushTask, {
          maxWaitMs: LOCK_MAX_WAIT_MS,
        });
        await retryIfStillFailing(startedByTimer);
        return result;
      } catch (error) {
        if (!isCrossTabLockTimeout(error)) {
          await retryIfStillFailing(startedByTimer);
          throw error;
        }
        // Another tab holds the outbox and does not let go (a hung request, a
        // throttled background tab). Nothing was sent, so no row has failed:
        // try again later rather than wait for the next write or reconnect.
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void runner.flush(), LOCK_BUSY_RETRY_MS);
        return undefined as T;
      }
    });
    this.runners.set(username, runner);
    return runner;
  }
}
